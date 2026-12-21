import { invoke } from '@tauri-apps/api/core'

import type { SummaryFieldPath } from '@/features/logs/cloud-logging'
import type { CloudViewerChange } from '@/features/logs/log-types'
import type { CachedCloudLogCursor, CachedCloudLogPage, CloudLogCursor, CloudLogInterval, CloudLogPage, CloudLogRange, CloudLogTimeline, CloudLogView, CloudLogViewOptions, CloudProject, CloudProjectError, CloudProjectLog, CloudSourcePreferences, CloudTailUpdate } from '@/lib/bindings'

import { HISTORY_LIMIT } from '@/features/logs/log-history'
import { parseLogTimestamp } from '@/features/logs/log-timestamp'
import { createStore } from '@/lib/store'

const MAX_ACTIVE_READS = 2
const MAX_LOG_CHARACTERS = 8 * 1024 * 1024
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

interface LogSnapshot {
  id: number
  entries: (CloudProjectLog & { id: number })[]
}

interface CloudLogHistory {
  snapshot: LogSnapshot
  older: CloudLogCursor | null
  cachedOlder?: CachedCloudLogCursor | null
  context?: CloudLogInterval
}

interface CloudTimelineSelection {
  id: number
  counts: CloudLogTimeline | null
  cached: boolean
  loading: boolean
  error?: string
  interval?: CloudLogInterval
  contextStart?: number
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
  historyError?: string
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

function precedingInterval({ history, timeline }: CloudProjectSelection): CloudLogInterval | undefined {
  const start = timeline?.contextStart
  const end = timeline?.interval?.start
  if (!history?.context && start !== undefined && end !== undefined && start < end) {
    return {
      start,
      end
    }
  }
}

export function cloudOlderLogSource(selection: CloudProjectSelection, connection: CloudConnection | undefined, fill = false) {
  const { history, snapshot } = selection
  const offline = selection.mode === 'offline' || connection?.kind === 'offline'
  if (!offline && (history ? history.older : selection.older)) {
    return 'cloud'
  }

  const cursor = history ? history.cachedOlder : selection.cachedOlder
  if (cursor || (offline && cursor === undefined && (history?.snapshot ?? snapshot)?.entries.length)) {
    return 'cache'
  }

  if (fill && precedingInterval(selection)) {
    return offline ? 'cache' : 'cloud'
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

  function mergeEntries(selection: CloudProjectSelection, incoming: (CloudProjectLog & { id?: number })[], order: 'latest' | 'older' | 'fill' = 'latest'): LogSnapshot {
    const older = order !== 'latest'
    const snapshot = older ? selection.history?.snapshot ?? selection.snapshot : selection.snapshot
    const previous = snapshot?.entries ?? []
    const clearedKeys = older ? undefined : cleared.get(selection.id)
    const keys = new Set(previous.map((entry) => entry.key))
    const additions = incoming.flatMap((entry) => {
      if (keys.has(entry.key) || clearedKeys?.has(entry.key) || entry.text.length > MAX_LOG_CHARACTERS) {
        return []
      }

      keys.add(entry.key)
      return [{
        ...entry,
        id: entry.id ?? ++nextLine
      }]
    })

    if (!additions.length && snapshot) {
      return snapshot
    }

    // Older pages can include entries with the same timestamp as the first visible row.
    const entries = older ? [...additions, ...previous] : [...previous, ...additions]
    entries.sort((a, b) => {
      const first = logTime(a)
      const second = logTime(b)
      return (first.milliseconds || 0) - (second.milliseconds || 0) || first.subMillisecondNanos - second.subMillisecondNanos
    })

    let count = 0
    let characters = 0
    // Filling the viewport must keep the clicked interval when history reaches the memory limit.
    const keepOldest = order === 'older'
    while (count < entries.length && count < HISTORY_LIMIT) {
      const index = keepOldest ? count : entries.length - 1 - count
      characters += entries[index].text.length
      if (characters > MAX_LOG_CHARACTERS) {
        break
      }

      count++
    }

    return {
      id: selection.id,
      entries: keepOldest ? entries.slice(0, count) : entries.slice(entries.length - count)
    }
  }

  function mergeRecentPage(selection: CloudProjectSelection, entries: CloudProjectLog[], refreshHistory: boolean) {
    const snapshot = mergeEntries(selection, entries)
    const history = selection.history
    if (!refreshHistory || !history) {
      return { snapshot }
    }

    // Include entries that have arrived in the live buffer since the user scrolled back.
    const visible = mergeEntries({
      ...selection,
      snapshot: history.snapshot
    }, snapshot.entries)

    if (visible === history.snapshot) {
      return { snapshot }
    }

    return {
      snapshot,
      history: {
        ...history,
        snapshot: visible
      }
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

  function trackAccess(projectId: string) {
    const check = {
      lastResult: 0
    }

    accessChecks.set(projectId, check)
    return check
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

  async function connect(projectId: string) {
    const existing = accessChecks.get(projectId)
    const request = ++nextRequest
    try {
      await invoke('add_cloud_project', { projectId })
      const current = getSnapshot()
      const tracked = accessChecks.get(projectId)
      const check = tracked ?? trackAccess(projectId)

      set({
        ...current,
        projects: tracked
          ? current.projects
          : [...current.projects, {
            projectId,
            views: [],
            connection: { kind: 'checking' }
          }]
      })

      updateConnection(projectId, check, request, { kind: 'connected' })
    } catch (error) {
      const failure = projectError(error)
      if (existing) {
        reportFailure(projectId, existing, request, failure)
      }

      throw new Error(failure.message, { cause: error })
    }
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
      const { entries, older } = await invoke<CloudLogPage>('read_cloud_project', {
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
      const { entries, older } = await invoke<CachedCloudLogPage>('read_cached_cloud_logs', {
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
      const counts = await invoke<CloudLogTimeline>('read_cloud_timeline', {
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
      const counts = await invoke<CloudLogTimeline | null>('read_cloud_timeline', {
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

  function select(pane: string, projectId: string, viewName: string | null, range: CloudLogRange) {
    if (!accessChecks.has(projectId)) {
      return
    }

    const current = getSnapshot()
    const previous = current.selections[pane]
    if (previous?.projectId === projectId && previous.viewName === viewName && previous.range === range) {
      return
    }

    if (previous) {
      cleared.delete(previous.id)
      manualReads.delete(previous.id)
    }

    historyReads.delete(pane)
    const selection = newSelection(pane, projectId, viewName, range)
    set({
      ...current,
      selections: {
        ...current.selections,
        [pane]: selection
      }
    })

    void readSelected()
    void restoreCache(selection)
  }

  function setTimeline(pane: string, visible: boolean) {
    const selection = getSnapshot().selections[pane]
    if (!selection || Boolean(selection.timeline) === visible) {
      return
    }

    if (!visible && selection.timeline?.interval) {
      close(pane)
      select(pane, selection.projectId, selection.viewName, selection.range)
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
        cached: false
      }),
      loadingOlder: false,
      loading: false,
      streaming: false,
      mode: 'timeline',
      error: '',
      timeline: {
        ...timeline,
        interval: selected,
        contextStart: refreshing ? timeline.contextStart : bounds?.start,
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
          page = await invoke<CloudLogPage>('read_cloud_project', args)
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

      const cachedPage = cached ? await invoke<CachedCloudLogPage>('read_cached_cloud_logs', args) : undefined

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
        historyError: undefined,
        cached: false,
        timeline: current.timeline?.interval
          ? {
            ...current.timeline,
            contextStart: undefined,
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
      cleared.delete(selection.id)
      historyReads.delete(pane)
      manualReads.delete(selection.id)
      const selections = { ...current.selections }
      delete selections[pane]
      set({
        ...current,
        selections
      })
    }
  }

  async function loadOlder(pane: string, fill = false) {
    const workspace = getSnapshot()
    const selection = workspace.selections[pane]
    if (!selection || selection.loadingOlder || selection.timeline?.loadingInterval) {
      return
    }

    const { id, projectId, viewName, range, timeline } = selection
    const check = accessChecks.get(projectId)
    const connection = workspace.projects.find((project) => project.projectId === projectId)?.connection
    const source = cloudOlderLogSource(selection, connection, fill)
    if (!source) {
      return
    }

    const earlier = fill && !cloudOlderLogSource(selection, connection) ? precedingInterval(selection) : undefined
    const context = earlier ?? selection.history?.context
    const interval = context ?? timeline?.interval
    const previous = selection.history?.snapshot ?? selection.snapshot
    const first = earlier ? undefined : previous?.entries[0]
    const from = first
      ? {
        timestamp: first.cloudEntry.timestamp ?? null,
        key: null
      }
      : null

    let older = selection.history ? selection.history.older : selection.older
    let cachedOlder = selection.history ? selection.history.cachedOlder : selection.cachedOlder
    if (earlier) {
      older = null
      cachedOlder = undefined
    }

    let cached = source === 'cache'
    const args = {
      projectId,
      viewName,
      range,
      ...(interval && { interval })
    }

    const request = Symbol()
    historyReads.set(pane, request)
    updateSelection(pane, id, (current) => ({
      ...current,
      loadingOlder: true,
      historyError: undefined
    }))

    try {
      while (historyReads.get(pane) === request) {
        const accessRequest = cached ? undefined : ++nextRequest
        let entries: CloudProjectLog[]
        if (accessRequest === undefined) {
          const page = await invoke<CachedCloudLogPage>('read_cached_cloud_logs', {
            ...args,
            before: cachedOlder ?? from
          })

          entries = page.entries
          cachedOlder = page.older
        } else {
          try {
            const page = await invoke<CloudLogPage>('read_cloud_project', {
              ...args,
              before: older
            })

            entries = page.entries
            const next = page.older
            older = next && older && next.timestamp === older.timestamp && next.count <= older.count ? null : next
            cachedOlder = undefined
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

            if (cachedOlder === null) {
              throw error
            }

            cached = true
            continue
          }
        }

        if (historyReads.get(pane) !== request) {
          return
        }

        if (accessRequest !== undefined && check) {
          updateConnection(projectId, check, accessRequest, { kind: 'connected' })
        }

        let loadingOlder = false
        updateSelection(pane, id, (current) => {
          const visible = current.history?.snapshot ?? current.snapshot
          const snapshot = mergeEntries(current, entries, fill ? 'fill' : 'older')
          loadingOlder = snapshot === visible && Boolean(cached ? cachedOlder : older)
          return {
            ...current,
            loadingOlder,
            history: {
              snapshot,
              older,
              cachedOlder,
              ...(context && { context })
            }
          }
        })

        if (!loadingOlder) {
          return
        }
      }
    } catch (error) {
      if (historyReads.get(pane) === request) {
        updateSelection(pane, id, (current) => ({
          ...current,
          loadingOlder: false,
          historyError: projectError(error).message
        }))
      }
    } finally {
      if (historyReads.get(pane) === request) {
        historyReads.delete(pane)
      }
    }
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

  function saveView(projectId: string, oldName: string | null, name: string, filter: string, options?: CloudLogViewOptions) {
    return writeSettings(async () => {
      const view = await invoke<CloudLogView>('save_cloud_log_view', {
        projectId,
        oldName,
        name,
        filter,
        ...(options && { options })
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
    loadOlder,
    refresh,
    refreshTimeline,
    removeProject,
    removeView,
    restore,
    returnToLive,
    saveView,
    select,
    setSummaryField,
    setTimeline,
    setViewer,
    tailUpdate,
    toggleTraceGrouping,
    subscribe
  }
}
