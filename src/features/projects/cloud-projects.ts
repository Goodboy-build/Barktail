import { invoke } from '@tauri-apps/api/core'

import type { CloudLogCursor, CloudLogPage, CloudLogRange, CloudLogView, CloudProject, CloudProjectError, CloudProjectLog, CloudTailUpdate } from '@/lib/bindings'

import { HISTORY_LIMIT } from '@/features/logs/log-history'
import { createStore } from '@/lib/store'

const MAX_ACTIVE_READS = 2
const MAX_LOG_CHARACTERS = 8 * 1024 * 1024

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

export interface CloudProjectSelection {
  id: number
  pane: string
  projectId: string
  viewName: string | null
  range: CloudLogRange
  snapshot: LogSnapshot | null
  older: CloudLogCursor | null
  history?: { snapshot: LogSnapshot, older: CloudLogCursor | null }
  loadingOlder?: boolean
  historyError?: string
  loading: boolean
  error: string
  mode: 'pending' | 'tail' | 'poll' | 'offline'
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
  const historyReads = new Map<string, symbol>()
  const cleared = new Map<number, ReadonlySet<string>>()
  let checking = false
  let nextRequest = 0
  let nextLine = 0

  function mergeEntries(selection: CloudProjectSelection, incoming: CloudProjectLog[], older = false): LogSnapshot {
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
        id: ++nextLine
      }]
    })

    if (!additions.length && snapshot) {
      return snapshot
    }

    const entries = [...previous, ...additions].sort((a, b) => {
      const first = a.cloudEntry.timestamp ?? ''
      const second = b.cloudEntry.timestamp ?? ''
      const delta = (Date.parse(first) || 0) - (Date.parse(second) || 0)
      return delta || first.localeCompare(second) || a.id - b.id
    })

    let count = 0
    let characters = 0
    while (count < entries.length && count < HISTORY_LIMIT) {
      const index = older ? count : entries.length - 1 - count
      characters += entries[index].text.length
      if (characters > MAX_LOG_CHARACTERS) {
        break
      }

      count++
    }

    return {
      id: selection.id,
      entries: older ? entries.slice(0, count) : entries.slice(entries.length - count)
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
      set({
        ...current,
        selections: {
          ...current.selections,
          [pane]: change(selection)
        }
      })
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

    activeReads.add(id)
    try {
      const { entries, older } = await invoke<CloudLogPage>('read_cloud_project', {
        projectId,
        viewName,
        range
      })

      updateConnection(projectId, check, request, { kind: 'connected' })
      updateSelection(pane, id, (selection) => ({
        ...selection,
        snapshot: mergeEntries(selection, previousClear === cleared.get(id) ? entries : []),
        older: selection.older ?? older,
        error: '',
        loading: false,
        mode: selection.mode === 'poll' ? 'poll' : 'tail',
        cached: false
      }))
    } catch (error) {
      const failure = projectError(error)
      reportFailure(projectId, check, request, failure)
      updateSelection(pane, id, (selection) => ({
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
      const entries = await invoke<CloudProjectLog[]>('read_cached_cloud_logs', {
        projectId,
        viewName,
        range
      })

      if (entries.length && previousClear === cleared.get(id)) {
        updateSelection(pane, id, (selection) => ({
          ...selection,
          snapshot: mergeEntries(selection, entries),
          cached: selection.cached || selection.snapshot === null
        }))
      }
    } catch {
      // An unreadable cache does not prevent connecting to the project.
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

  function refresh(pane: string, retryTail = true) {
    const selection = getSnapshot().selections[pane]
    if (selection && !selection.loading) {
      updateSelection(pane, selection.id, (current) => ({
        ...current,
        loading: true,
        mode: retryTail && current.mode !== 'tail' ? 'pending' : current.mode,
        liveMessage: retryTail ? undefined : current.liveMessage
      }))

      void readSelected()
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
    } else {
      updateSelection(pane, id, (current) => ({
        ...current,
        streaming: true,
        snapshot: update.kind === 'entries' ? mergeEntries(current, update.entries) : current.snapshot,
        cached: update.kind === 'entries' ? false : current.cached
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
        cached: false
      }))
    }
  }

  function close(pane: string) {
    const current = getSnapshot()
    const selection = current.selections[pane]
    if (selection) {
      cleared.delete(selection.id)
      historyReads.delete(pane)
      const selections = { ...current.selections }
      delete selections[pane]
      set({
        ...current,
        selections
      })
    }
  }

  async function loadOlder(pane: string) {
    const selection = getSnapshot().selections[pane]
    const before = selection?.history ? selection.history.older : selection?.older
    if (!selection || !before || selection.loadingOlder || selection.mode === 'offline') {
      return
    }

    const { id, projectId, viewName, range } = selection
    const request = Symbol()
    historyReads.set(pane, request)
    updateSelection(pane, id, (current) => ({
      ...current,
      loadingOlder: true,
      historyError: undefined
    }))

    try {
      const { entries, older } = await invoke<CloudLogPage>('read_cloud_project', {
        projectId,
        viewName,
        range,
        before
      })

      if (historyReads.get(pane) === request) {
        updateSelection(pane, id, (current) => ({
          ...current,
          loadingOlder: false,
          history: {
            snapshot: mergeEntries(selection, entries, true),
            older
          }
        }))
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
    if (selection?.history || selection?.loadingOlder || selection?.historyError) {
      historyReads.delete(pane)
      updateSelection(pane, selection.id, (current) => ({
        ...current,
        history: undefined,
        loadingOlder: false,
        historyError: undefined
      }))
    }
  }

  async function saveView(projectId: string, oldName: string | null, name: string, filter: string) {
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
  }

  async function removeView(projectId: string, name: string) {
    await invoke('remove_cloud_log_view', {
      projectId,
      name
    })

    updateProject(projectId, (project) => ({
      ...project,
      views: project.views.filter((view) => view.name !== name)
    }))

    closeMatching((selection) => selection.projectId === projectId && selection.viewName === name)
  }

  async function removeProject(projectId: string) {
    await invoke('remove_cloud_project', { projectId })
    closeMatching((selection) => selection.projectId === projectId)
    const current = getSnapshot()
    accessChecks.delete(projectId)
    set({
      ...current,
      projects: current.projects.filter((project) => project.projectId !== projectId)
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
    loadOlder,
    refresh,
    removeProject,
    removeView,
    restore,
    returnToLive,
    saveView,
    select,
    tailUpdate,
    subscribe
  }
}
