import { invoke } from '@tauri-apps/api/core'

import type { CloudHistoryPage, CloudLogHistory, CloudLogMergeOrder, CloudNewerHistory, LogSnapshot } from './cloud-log-history'
import type { SummaryFieldPath } from '@/features/logs/cloud-logging'
import type { HistoryDirection } from '@/features/logs/log-history'
import type { CloudViewerChange } from '@/features/logs/log-types'
import type { LogValueFilter } from '@/features/logs/log-value-filter'
import type { CachedCloudLogCursor, CloudLogCursor, CloudLogInterval, CloudLogPage, CloudLogRange, CloudLogTimeline, CloudLogView, CloudProject, CloudProjectError, CloudProjectLog, CloudSourcePreferences, CloudTailUpdate } from '@/lib/bindings'

import { HISTORY_LIMIT } from '@/features/logs/log-history'
import { parseLogTimestamp } from '@/features/logs/log-timestamp'
import { createStore } from '@/lib/store'

import { advanceCloudHistory, applyCloudHistoryPage, cachedHistoryPageRequest, cloudHistoryPageRequest, compareLogTimes, mergeCloudLogEntries, planCloudHistory, resumeOlderFromWindow } from './cloud-log-history'
import { readCachedCloudLogs, readCloudProject, readCloudTimeline } from './cloud-log-reads'

export { cloudNewerLogSource, cloudOlderLogSource } from './cloud-log-history'

const MAX_ACTIVE_READS = 2
const DAY_MS = 86_400_000
const rangeDays = {
  day: 1,
  week: 7,
  fortnight: 14,
  month: 30
} satisfies Record<CloudLogRange, number>

export type CloudConnection =
  | { kind: 'checking' | 'connected' }
  | { kind: 'offline', message: string }

export interface CloudProjectConnection extends CloudProject {
  connection: CloudConnection
}

interface CloudTimelineSelection {
  id: number
  counts: CloudLogTimeline | null
  cached: boolean
  loading: boolean
  error?: string
  interval?: CloudLogInterval
  bounds?: CloudLogInterval
  newer?: CloudNewerHistory
  loadingInterval?: boolean
  intervalError?: string
}

export interface CloudProjectSelection {
  id: number
  pane: string
  projectId: string
  viewName: string | null
  range: CloudLogRange
  snapshot: LogSnapshot | null
  older: CloudLogCursor | null
  cachedOlder?: CachedCloudLogCursor | null
  timeline?: CloudTimelineSelection
  history?: CloudLogHistory
  loadingOlder?: boolean
  loadingNewer?: boolean
  historyError?: string
  newerError?: string
  valueFilter?: LogValueFilter
  loading: boolean
  error: string
  mode: 'pending' | 'tail' | 'poll' | 'timeline' | 'offline'
  streaming: boolean
  cached: boolean
  liveMessage?: string
}

interface CloudWorkspace {
  projects: CloudProjectConnection[]
  selections: Partial<Record<string, CloudProjectSelection>>
}

interface AccessCheck {
  lastResult: number
}

function projectError(error: unknown): CloudProjectError {
  if (typeof error === 'object' && error && 'kind' in error && 'message' in error
    && typeof error.message === 'string'
    && (error.kind === 'connection' || error.kind === 'filter' || error.kind === 'request')) {
    return {
      kind: error.kind,
      message: error.message
    }
  }

  return {
    kind: 'request',
    message: typeof error === 'string' || error instanceof Error ? String(error) : 'Could not load Google Cloud logs. Try again.'
  }
}

export function createCloudWorkspace() {
  const { getSnapshot, set, subscribe } = createStore<CloudWorkspace>({
    projects: [],
    selections: {}
  })

  const accessChecks = new Map<string, AccessCheck>()
  const activeReads = new Set<number>()
  const manualReads = new Set<number>()
  const activeTimelineReads = new Set<number>()
  const historyReads = new Map<string, symbol>()
  const cleared = new Map<number, ReadonlySet<string>>()
  const logTimes = new WeakMap<CloudProjectLog['cloudEntry'], ReturnType<typeof parseLogTimestamp>>()
  let checking = false
  let nextRequest = 0
  let nextLine = 0
  let lastSettingsWrite: Promise<unknown> = Promise.resolve()

  function writeSettings<T>(write: () => Promise<T>) {
    // Apply each saved snapshot in order, even when two panes edit the same view.
    const pending = lastSettingsWrite.then(write, write)
    lastSettingsWrite = pending
    return pending
  }

  function logTime({ cloudEntry }: CloudProjectLog) {
    const known = logTimes.get(cloudEntry)
    if (known) {
      return known
    }

    const time = parseLogTimestamp(cloudEntry.timestamp)
    logTimes.set(cloudEntry, time)
    return time
  }

  function mergeEntries(selection: CloudProjectSelection, incoming: (CloudProjectLog & { id?: number })[], order: CloudLogMergeOrder = 'latest'): LogSnapshot {
    const clearedKeys = order === 'latest' ? cleared.get(selection.id) : undefined
    const merged = mergeCloudLogEntries(selection, incoming, order, logTime, nextLine, clearedKeys)
    nextLine = merged.lastRowId
    return merged.snapshot
  }

  function mergeRecentPage(selection: CloudProjectSelection, entries: CloudProjectLog[], refreshHistory: boolean) {
    const snapshot = mergeEntries(selection, entries)
    const history = selection.history
    if (!refreshHistory || !history) {
      return { snapshot }
    }

    const bounds = selection.timeline?.bounds
    let entriesInView = snapshot.entries
    if (bounds) {
      // Refreshing the selected bar must not reinsert rows across a gap left by paging.
      const first = history.snapshot.entries[0]
      const start = first && logTime(first)
      const newer = selection.timeline?.newer
      const end = newer && parseLogTimestamp(newer.from)
      entriesInView = entriesInView.filter((entry) => {
        const time = logTime(entry)
        return (!start || !Number.isFinite(start.milliseconds) || compareLogTimes(time, start) >= 0)
          && (!end || compareLogTimes(time, end) <= 0)
      })
    }

    // Include entries that have arrived since the user scrolled back.
    const visible = mergeEntries({
      ...selection,
      snapshot: history.snapshot
    }, entriesInView)

    if (visible === history.snapshot) {
      return { snapshot }
    }

    const updated = {
      ...history,
      snapshot: visible
    }

    return {
      snapshot,
      history: bounds ? resumeOlderFromWindow(updated, history.snapshot, bounds) : updated
    }
  }

  function newSelection(pane: string, projectId: string, viewName: string | null, range: CloudLogRange): CloudProjectSelection {
    return {
      id: ++nextRequest,
      pane,
      projectId,
      viewName,
      range,
      snapshot: null,
      older: null,
      loading: true,
      error: '',
      mode: 'pending',
      streaming: false,
      cached: false
    }
  }

  function updateSelection(pane: string, id: number, change: (selection: CloudProjectSelection) => CloudProjectSelection) {
    const current = getSnapshot()
    const selection = current.selections[pane]
    if (selection?.id === id) {
      const next = change(selection)
      if (next !== selection) {
        set({
          ...current,
          selections: {
            ...current.selections,
            [pane]: next
          }
        })
      }
    }
  }

  function trackAccess(projectId: string, lastResult = 0) {
    accessChecks.set(projectId, { lastResult })
  }

  function restore(projects: CloudProject[]) {
    accessChecks.clear()
    cleared.clear()
    historyReads.clear()
    manualReads.clear()
    set({
      projects: projects.map((project) => {
        trackAccess(project.projectId)
        return {
          ...project,
          connection: { kind: 'checking' }
        }
      }),
      selections: {}
    })
  }

  function updateProject(projectId: string, change: (project: CloudProjectConnection) => CloudProjectConnection) {
    const current = getSnapshot()
    set({
      ...current,
      projects: current.projects.map((project) => project.projectId === projectId ? change(project) : project)
    })
  }

  function updateConnection(projectId: string, check: AccessCheck, request: number, connection: CloudConnection) {
    // A previous check must not overwrite a newer result or a reopened project.
    if (accessChecks.get(projectId) !== check || check.lastResult > request) {
      return
    }

    check.lastResult = request
    updateProject(projectId, (project) => ({
      ...project,
      connection
    }))
  }

  function reportFailure(projectId: string, check: AccessCheck, request: number, error: CloudProjectError) {
    if (error.kind === 'connection') {
      updateConnection(projectId, check, request, {
        kind: 'offline',
        message: error.message
      })
    }
  }

  async function checkConnections() {
    if (checking) {
      return
    }

    checking = true
    try {
      // Check each saved project once, regardless of its number of views.
      for (const { projectId } of getSnapshot().projects) {
        const check = accessChecks.get(projectId)
        if (!check) {
          continue
        }

        const request = ++nextRequest
        try {
          await invoke('check_cloud_project', { projectId })
          updateConnection(projectId, check, request, { kind: 'connected' })
        } catch (error) {
          updateConnection(projectId, check, request, {
            kind: 'offline',
            message: projectError(error).message
          })
        }
      }
    } finally {
      checking = false
    }
  }

  async function saveProjectAccount<T>(
    command: 'add_cloud_project' | 'set_cloud_project_account',
    projectId: string,
    account: string | undefined,
    request: number
  ) {
    const project = getSnapshot().projects.find((project) => project.projectId === projectId)
    const check = accessChecks.get(projectId)
    try {
      return await invoke<T>(command, {
        projectId,
        account
      })
    } catch (error) {
      const failure = projectError(error)
      if (project && check && project.account === account) {
        reportFailure(projectId, check, request, failure)
      }

      throw new Error(failure.message, { cause: error })
    }
  }

  function connect(projectId: string, account?: string) {
    return writeSettings(async () => {
      const request = ++nextRequest
      const saved = await saveProjectAccount<CloudProject>('add_cloud_project', projectId, account, request)
      const tracked = accessChecks.get(projectId)
      if (tracked) {
        updateConnection(projectId, tracked, request, { kind: 'connected' })
        return
      }

      const current = getSnapshot()
      trackAccess(projectId, request)
      set({
        ...current,
        projects: [...current.projects, {
          ...saved,
          connection: { kind: 'connected' }
        }]
      })
    })
  }

  function setAccount(projectId: string, account?: string) {
    return writeSettings(async () => {
      const request = ++nextRequest
      const savedAccount = await saveProjectAccount<string | null>('set_cloud_project_account', projectId, account, request)

      const current = getSnapshot()
      const project = current.projects.find((project) => project.projectId === projectId)
      const check = accessChecks.get(projectId)
      if (!project || !check) {
        return
      }

      const updatedAccount = savedAccount ?? undefined
      if (project.account === updatedAccount) {
        updateConnection(projectId, check, request, { kind: 'connected' })
        return
      }

      // Retire outstanding access checks and pane requests before opening the new account.
      trackAccess(projectId, request)
      const selections = { ...current.selections }
      const reopened: CloudProjectSelection[] = []
      for (const [pane, selection] of Object.entries(selections)) {
        if (selection?.projectId === projectId) {
          forgetSelection(selection)
          const next = newSelection(pane, projectId, selection.viewName, selection.range)
          selections[pane] = next
          reopened.push(next)
        }
      }

      const updated: CloudProjectConnection = {
        ...project,
        account: updatedAccount,
        connection: { kind: 'connected' }
      }

      set({
        ...current,
        projects: current.projects.map((existing) => existing === project ? updated : existing),
        selections
      })

      reopened.forEach(loadSelection)
    })
  }

  async function readSelected() {
    // Keep at most two recent reads in flight across the open panes.
    const pending = Object.values(getSnapshot().selections).find((selection) => selection?.loading && !activeReads.has(selection.id))
    if (!pending || activeReads.size >= MAX_ACTIVE_READS) {
      return
    }

    const { id, pane, projectId, viewName, range } = pending
    const check = accessChecks.get(projectId)
    if (!check) {
      return
    }

    const request = ++nextRequest
    const previousClear = cleared.get(id)
    const refreshHistory = manualReads.delete(id)

    activeReads.add(id)
    try {
      const { entries, older } = await readCloudProject({
        projectId,
        viewName,
        range
      })

      updateConnection(projectId, check, request, { kind: 'connected' })
      updateSelection(pane, id, (selection) => selection.timeline?.interval
        ? selection
        : ({
          ...selection,
          ...mergeRecentPage(selection, previousClear === cleared.get(id) ? entries : [], refreshHistory),
          older: selection.older ?? older,
          cachedOlder: undefined,
          error: '',
          loading: false,
          mode: selection.mode === 'poll' ? 'poll' : 'tail',
          cached: false
        }))
    } catch (error) {
      const failure = projectError(error)
      reportFailure(projectId, check, request, failure)
      updateSelection(pane, id, (selection) => selection.timeline?.interval
        ? selection
        : ({
          ...selection,
          error: failure.message,
          loading: false,
          mode: 'offline',
          streaming: false
        }))
    } finally {
      activeReads.delete(id)
      void readSelected()
    }
  }

  async function restoreCache({ id, pane, projectId, viewName, range }: CloudProjectSelection) {
    const previousClear = cleared.get(id)
    try {
      const { entries, older } = await readCachedCloudLogs({
        projectId,
        viewName,
        range
      })

      if (entries.length && previousClear === cleared.get(id)) {
        updateSelection(pane, id, (selection) => selection.timeline?.interval
          ? selection
          : ({
            ...selection,
            snapshot: mergeEntries(selection, entries),
            cachedOlder: selection.snapshot ? undefined : older,
            cached: selection.cached || selection.snapshot === null
          }))
      }
    } catch {
      // An unreadable cache does not prevent connecting to the project.
    }
  }

  function updateTimeline(pane: string, timelineId: number, change: (timeline: CloudTimelineSelection) => CloudTimelineSelection) {
    const selection = getSnapshot().selections[pane]
    const timeline = selection?.timeline
    if (selection && timeline?.id === timelineId) {
      updateSelection(pane, selection.id, (current) => ({
        ...current,
        timeline: change(timeline)
      }))
    }
  }

  async function readTimeline() {
    // Chart counts have their own queue so a slow query can't delay recent logs.
    const pending = Object.values(getSnapshot().selections).find((selection) => selection?.timeline?.loading && !activeTimelineReads.has(selection.timeline.id))
    const timeline = pending?.timeline
    if (!pending || !timeline || activeTimelineReads.size >= MAX_ACTIVE_READS) {
      return
    }

    const { pane, projectId, viewName, range } = pending
    const check = accessChecks.get(projectId)
    if (!check) {
      return
    }

    const request = ++nextRequest
    activeTimelineReads.add(timeline.id)
    try {
      const counts = await readCloudTimeline({
        projectId,
        viewName,
        range,
        cached: false
      })

      if (getSnapshot().selections[pane]?.timeline?.id === timeline.id) {
        updateConnection(projectId, check, request, { kind: 'connected' })
        updateTimeline(pane, timeline.id, (current) => ({
          ...current,
          counts,
          cached: false,
          loading: false,
          error: undefined
        }))
      }
    } catch (error) {
      if (getSnapshot().selections[pane]?.timeline?.id === timeline.id) {
        const failure = projectError(error)
        reportFailure(projectId, check, request, failure)
        updateTimeline(pane, timeline.id, (current) => ({
          ...current,
          loading: false,
          error: failure.message
        }))
      }
    } finally {
      activeTimelineReads.delete(timeline.id)
      void readTimeline()
    }
  }

  async function restoreTimelineCache({ pane, projectId, viewName, range }: CloudProjectSelection, timelineId: number) {
    try {
      const counts = await readCloudTimeline({
        projectId,
        viewName,
        range,
        cached: true
      })

      if (counts) {
        updateTimeline(pane, timelineId, (current) => current.counts
          ? current
          : {
            ...current,
            counts,
            cached: true
          })
      }
    } catch {
      // The online timeline can still load when its cache is unreadable.
    }
  }

  function forgetSelection({ pane, id }: CloudProjectSelection) {
    cleared.delete(id)
    historyReads.delete(pane)
    manualReads.delete(id)
  }

  function loadSelection(selection: CloudProjectSelection) {
    void readSelected()
    void restoreCache(selection)
  }

  function select(pane: string, projectId: string, viewName: string | null, range: CloudLogRange, valueFilter?: LogValueFilter) {
    if (!accessChecks.has(projectId)) {
      return
    }

    const current = getSnapshot()
    const previous = current.selections[pane]
    if (previous?.projectId === projectId && previous.viewName === viewName && previous.range === range) {
      return
    }

    if (previous) {
      forgetSelection(previous)
    }

    const selection = {
      ...newSelection(pane, projectId, viewName, range),
      valueFilter
    }

    set({
      ...current,
      selections: {
        ...current.selections,
        [pane]: selection
      }
    })

    loadSelection(selection)
  }

  function setTimeline(pane: string, visible: boolean) {
    const selection = getSnapshot().selections[pane]
    if (!selection || Boolean(selection.timeline) === visible) {
      return
    }

    if (!visible && selection.timeline?.interval) {
      close(pane)
      select(pane, selection.projectId, selection.viewName, selection.range, selection.valueFilter)
      return
    }

    const timeline = visible
      ? {
        id: ++nextRequest,
        counts: null,
        cached: false,
        loading: true
      }
      : undefined

    updateSelection(pane, selection.id, (current) => ({
      ...current,
      timeline
    }))

    if (timeline) {
      void readTimeline()
      void restoreTimelineCache(selection, timeline.id)
    }
  }

  function refreshTimeline(pane: string) {
    const timeline = getSnapshot().selections[pane]?.timeline
    if (timeline && !timeline.loading) {
      updateTimeline(pane, timeline.id, (current) => ({
        ...current,
        loading: true
      }))

      void readTimeline()
    }
  }

  function setValueFilter(pane: string, valueFilter?: LogValueFilter) {
    const selection = getSnapshot().selections[pane]
    if (selection && selection.valueFilter !== valueFilter) {
      updateSelection(pane, selection.id, (current) => ({
        ...current,
        valueFilter
      }))
    }
  }

  function refresh(pane: string, manual = true) {
    const selection = getSnapshot().selections[pane]
    if (!selection || selection.loading) {
      return
    }

    if (selection.timeline?.interval) {
      if (manual) {
        void loadInterval(pane)
      }

      return
    }

    if (manual) {
      manualReads.add(selection.id)
    }

    updateSelection(pane, selection.id, (current) => ({
      ...current,
      loading: true,
      mode: manual && current.mode !== 'tail' ? 'pending' : current.mode,
      liveMessage: manual ? undefined : current.liveMessage
    }))

    void readSelected()
  }

  async function loadInterval(pane: string, interval?: CloudLogInterval) {
    const selection = getSnapshot().selections[pane]
    const timeline = selection?.timeline
    const selected = interval ?? timeline?.interval
    if (!selection || !timeline || !selected || timeline.loadingInterval) {
      return
    }

    // Chart bounds can move after a bar was selected from cached counts.
    const bounds = timeline.counts?.interval
    if (interval && (!bounds || interval.start >= interval.end || interval.start < bounds.start || interval.end > bounds.end)) {
      return
    }

    const refreshing = interval === undefined
    const visible = selection.history?.snapshot ?? selection.snapshot
    let newer = timeline.newer
    if (!refreshing) {
      newer = bounds && selected.end < bounds.end ? { from: new Date(selected.end).toISOString() } : undefined
    }

    const { id, projectId, viewName, range } = selection
    const request = Symbol()
    const check = accessChecks.get(projectId)
    const accessRequest = ++nextRequest
    historyReads.set(pane, request)
    updateSelection(pane, id, (current) => ({
      ...current,
      ...(!refreshing && {
        snapshot: null,
        older: null,
        cachedOlder: undefined,
        history: undefined,
        historyError: undefined,
        newerError: undefined,
        cached: false
      }),
      loadingOlder: false,
      loadingNewer: false,
      loading: false,
      streaming: false,
      mode: 'timeline',
      error: '',
      timeline: {
        ...timeline,
        interval: selected,
        bounds: refreshing ? timeline.bounds : bounds,
        newer,
        loadingInterval: true,
        intervalError: undefined
      }
    }))

    const args = {
      projectId,
      viewName,
      range,
      interval: selected
    }

    let cached = !refreshing && getSnapshot().projects.find((project) => project.projectId === projectId)?.connection.kind === 'offline'
    let intervalError: string | undefined
    try {
      let page: CloudLogPage = {
        entries: [],
        older: null
      }

      if (!cached) {
        try {
          page = await readCloudProject(args)
        } catch (error) {
          if (historyReads.get(pane) !== request) {
            return
          }

          const failure = projectError(error)
          if (failure.kind !== 'connection') {
            throw error
          }

          if (check) {
            reportFailure(projectId, check, accessRequest, failure)
          }

          if (refreshing && visible?.entries.length) {
            throw error
          }

          cached = true
        }
      }

      if (historyReads.get(pane) !== request) {
        return
      }

      const cachedPage = cached ? await readCachedCloudLogs(args) : undefined

      if (historyReads.get(pane) === request) {
        if (!cached && check) {
          updateConnection(projectId, check, accessRequest, { kind: 'connected' })
        }

        cleared.delete(id)
        updateSelection(pane, id, (current) => {
          const entries = cachedPage?.entries ?? page.entries
          return {
            ...current,
            cached,
            ...mergeRecentPage(current, entries, refreshing),
            historyError: undefined,
            older: refreshing ? current.older ?? page.older : page.older,
            cachedOlder: refreshing ? current.cachedOlder ?? cachedPage?.older : cachedPage?.older
          }
        })
      }
    } catch (error) {
      intervalError = projectError(error).message
    } finally {
      if (historyReads.get(pane) === request) {
        historyReads.delete(pane)
        updateTimeline(pane, timeline.id, (current) => ({
          ...current,
          loadingInterval: false,
          intervalError
        }))
      }
    }
  }

  function tailUpdate(pane: string, id: number, update: CloudTailUpdate) {
    const selection = getSnapshot().selections[pane]
    if (selection?.id !== id || selection.mode !== 'tail') {
      return
    }

    if (update.kind === 'finished') {
      const connection = update.error.kind === 'connection'
      const check = accessChecks.get(selection.projectId)
      if (connection && check) {
        reportFailure(selection.projectId, check, ++nextRequest, update.error)
      }

      updateSelection(pane, id, (current) => ({
        ...current,
        streaming: false,
        mode: connection ? 'offline' : 'poll',
        error: connection ? update.error.message : '',
        liveMessage: connection ? undefined : update.error.message
      }))
    } else if (update.kind === 'entries') {
      // Live tail can deliver delayed entries outside the pane's rolling range.
      const cutoff = Date.now() - rangeDays[selection.range] * DAY_MS
      const entries = update.entries.filter((entry) => {
        const { milliseconds } = logTime(entry)
        return Number.isNaN(milliseconds) || milliseconds >= cutoff
      })

      if (entries.length) {
        updateSelection(pane, id, (current) => ({
          ...current,
          streaming: true,
          snapshot: mergeEntries(current, entries),
          cachedOlder: undefined,
          cached: false
        }))
      }
    } else if (!selection.streaming) {
      updateSelection(pane, id, (current) => ({
        ...current,
        streaming: true
      }))
    }
  }

  function clear(pane: string) {
    const selection = getSnapshot().selections[pane]
    if (selection?.snapshot) {
      historyReads.delete(pane)
      const previous = cleared.get(selection.id) ?? []
      cleared.set(selection.id, new Set([...previous, ...selection.snapshot.entries.map(({ key }) => key)].slice(-HISTORY_LIMIT)))
      updateSelection(pane, selection.id, (current) => ({
        ...current,
        snapshot: {
          id: current.id,
          entries: []
        },
        history: undefined,
        loadingOlder: false,
        loadingNewer: false,
        historyError: undefined,
        newerError: undefined,
        cached: false,
        timeline: current.timeline?.interval
          ? {
            ...current.timeline,
            bounds: undefined,
            newer: undefined,
            loadingInterval: false
          }
          : current.timeline
      }))
    }
  }

  function close(pane: string) {
    const current = getSnapshot()
    const selection = current.selections[pane]
    if (selection) {
      forgetSelection(selection)
      const selections = { ...current.selections }
      delete selections[pane]
      set({
        ...current,
        selections
      })
    }
  }

  async function loadHistory(pane: string, direction: HistoryDirection, fill = false) {
    const workspace = getSnapshot()
    const selection = workspace.selections[pane]
    if (!selection || selection.loadingOlder || selection.loadingNewer || selection.timeline?.loadingInterval) {
      return
    }

    const { id, projectId } = selection
    const check = accessChecks.get(projectId)
    const connection = workspace.projects.find((project) => project.projectId === projectId)?.connection
    let read = planCloudHistory(selection, connection, direction)
    if (!read) {
      return
    }

    const newer = direction === 'newer'
    const request = Symbol()
    historyReads.set(pane, request)
    updateSelection(pane, id, (current) => ({
      ...current,
      ...(newer
        ? {
          loadingNewer: true,
          newerError: undefined
        }
        : {
          loadingOlder: true,
          historyError: undefined
        })
    }))

    try {
      while (historyReads.get(pane) === request) {
        const accessRequest = read.source === 'cache' ? undefined : ++nextRequest
        let result: CloudHistoryPage
        if (accessRequest === undefined) {
          result = {
            source: 'cache',
            page: await readCachedCloudLogs(cachedHistoryPageRequest(read))
          }
        } else {
          try {
            result = {
              source: 'cloud',
              page: await readCloudProject(cloudHistoryPageRequest(read))
            }
          } catch (error) {
            if (historyReads.get(pane) !== request) {
              return
            }

            const failure = projectError(error)
            if (failure.kind !== 'connection') {
              throw error
            }

            if (check) {
              reportFailure(projectId, check, accessRequest, failure)
            }

            if (read.cachedCursor === null) {
              throw error
            }

            read = {
              ...read,
              source: 'cache'
            }

            continue
          }
        }

        if (historyReads.get(pane) !== request) {
          return
        }

        const nextRead = advanceCloudHistory(read, result)
        if (accessRequest !== undefined && check) {
          updateConnection(projectId, check, accessRequest, { kind: 'connected' })
        }

        let loading = false
        const { entries } = result.page
        updateSelection(pane, id, (current) => {
          const snapshot = mergeEntries(current, entries, fill ? 'fill' : direction)
          const next = applyCloudHistoryPage(current, snapshot, nextRead, entries, fill)
          loading = Boolean(next.loadingOlder || next.loadingNewer)
          return next
        })

        if (!loading) {
          return
        }

        read = nextRead
      }
    } catch (error) {
      if (historyReads.get(pane) === request) {
        updateSelection(pane, id, (current) => ({
          ...current,
          ...(newer
            ? {
              loadingNewer: false,
              newerError: projectError(error).message
            }
            : {
              loadingOlder: false,
              historyError: projectError(error).message
            })
        }))
      }
    } finally {
      if (historyReads.get(pane) === request) {
        historyReads.delete(pane)
      }
    }
  }

  function loadOlder(pane: string, fill = false) {
    return loadHistory(pane, 'older', fill)
  }

  function loadNewer(pane: string) {
    return loadHistory(pane, 'newer')
  }

  function returnToLive(pane: string) {
    const selection = getSnapshot().selections[pane]
    if (selection && !selection.timeline?.interval && (selection.history || selection.loadingOlder || selection.historyError)) {
      historyReads.delete(pane)
      updateSelection(pane, selection.id, (current) => ({
        ...current,
        history: undefined,
        loadingOlder: false,
        historyError: undefined
      }))
    }
  }

  function saveView(projectId: string, oldName: string | null, name: string, filter: string) {
    return writeSettings(async () => {
      const view = await invoke<CloudLogView>('save_cloud_log_view', {
        projectId,
        oldName,
        name,
        filter
      })

      updateProject(projectId, (project) => ({
        ...project,
        views: oldName === null ? [...project.views, view] : project.views.map((saved) => saved.name === oldName ? view : saved)
      }))

      return view
    })
  }

  function setSummaryField(projectId: string, viewName: string | null, path: SummaryFieldPath, enabled: boolean) {
    return writeSettings(async () => {
      const fields = await invoke<SummaryFieldPath[]>('set_cloud_summary_field', {
        projectId,
        viewName,
        path,
        enabled
      })

      const summaryFields = fields.length ? fields : undefined
      updateProject(projectId, (project) => viewName === null
        ? {
          ...project,
          summaryFields
        }
        : {
          ...project,
          views: project.views.map((view) => view.name === viewName
            ? {
              ...view,
              summaryFields
            }
            : view)
        })
    })
  }

  function toggleTraceGrouping(projectId: string, viewName: string) {
    return writeSettings(async () => {
      const groupByTrace = await invoke<boolean>('toggle_cloud_trace_grouping', {
        projectId,
        viewName
      })

      updateProject(projectId, (project) => ({
        ...project,
        views: project.views.map((view) => view.name === viewName
          ? {
            ...view,
            groupByTrace
          }
          : view)
      }))
    })
  }

  function setViewer(projectId: string, viewName: string | null, change: CloudViewerChange) {
    return writeSettings(async () => {
      const preferences = await invoke<CloudSourcePreferences>('set_cloud_viewer', {
        projectId,
        viewName,
        change
      })

      updateProject(projectId, (project) => viewName === null
        ? {
          ...project,
          ...preferences
        }
        : {
          ...project,
          views: project.views.map((view) => view.name === viewName
            ? {
              ...view,
              ...preferences
            }
            : view)
        })
    })
  }

  function removeView(projectId: string, name: string) {
    return writeSettings(async () => {
      await invoke('remove_cloud_log_view', {
        projectId,
        name
      })

      updateProject(projectId, (project) => ({
        ...project,
        views: project.views.filter((view) => view.name !== name)
      }))

      closeMatching((selection) => selection.projectId === projectId && selection.viewName === name)
    })
  }

  function removeProject(projectId: string) {
    return writeSettings(async () => {
      await invoke('remove_cloud_project', { projectId })
      closeMatching((selection) => selection.projectId === projectId)
      const current = getSnapshot()
      accessChecks.delete(projectId)
      set({
        ...current,
        projects: current.projects.filter((project) => project.projectId !== projectId)
      })
    })
  }

  function closeMatching(matches: (selection: CloudProjectSelection) => boolean) {
    for (const [pane, selection] of Object.entries(getSnapshot().selections)) {
      if (selection && matches(selection)) {
        close(pane)
      }
    }
  }

  return {
    checkConnections,
    clear,
    close,
    connect,
    getSnapshot,
    loadInterval,
    loadNewer,
    loadOlder,
    refresh,
    refreshTimeline,
    removeProject,
    removeView,
    restore,
    returnToLive,
    saveView,
    setAccount,
    select,
    setSummaryField,
    setTimeline,
    setValueFilter,
    setViewer,
    tailUpdate,
    toggleTraceGrouping,
    subscribe
  }
}
