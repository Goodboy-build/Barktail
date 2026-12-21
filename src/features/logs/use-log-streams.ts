import { useState, useSyncExternalStore } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'

import type { LogLine, LogPaneId, TailStatus, TailUpdate, ViewerAction, ViewerChange, ViewerSettings, Worktree } from './log-types'
import type { StreamedLogLine } from '@/lib/bindings'

import { createStore } from '@/lib/store'

import { activeLogFiles, type LogFileSearch } from './log-file-search'
import { changeFileSelection, knownLogFiles, restoreFileSelection } from './log-file-selection'
import {
  HISTORY_LIMIT, HISTORY_SOURCES, type HistoryDirection, type LogHistory, mergeHistory, nextLivePage, resumeLive, startHistory
} from './log-history'

const ANIMATED_LINES_PER_UPDATE = 12

type WorktreeViewerChange = Exclude<ViewerChange, { kind: 'range' }>

function resolveViewerChange(viewer: ViewerSettings, action: ViewerAction, { status, lines }: Feed): WorktreeViewerChange {
  switch (action.kind) {
    case 'toggle':
      return {
        kind: action.control,
        enabled: !viewer[action.control]
      }
    case 'toggleFile':
    case 'files': {
      const files = status?.kind === 'watching' ? status.files : []
      const names = action.kind === 'toggleFile' ? [action.name] : action.names
      const changed = action.kind === 'toggleFile' || action.searchFiles ? names : null
      return {
        kind: 'files',
        selected: changeFileSelection(viewer.selectedFiles, action, files, lines),
        changed,
        available: changed ? [...(action.searchFiles ?? knownLogFiles(files, lines))] : []
      }
    }

    default:
      return action
  }
}

function applyViewerChange(viewer: ViewerSettings, change: WorktreeViewerChange): ViewerSettings {
  switch (change.kind) {
    case 'follow':
    case 'wrapLines':
    case 'showTimeline':
      return {
        ...viewer,
        [change.kind]: change.enabled
      }
    case 'sourceDisplay':
      return {
        ...viewer,
        sourceDisplay: change.display
      }
    case 'files':
      return {
        ...viewer,
        selectedFiles: change.selected,
        disabledFiles: []
      }
  }
}

type Feed = {
  status: TailStatus | null
  lines: LogLine[]
  history: LogHistory | null
  scrolledUp: boolean
  followRequest: number
  filter: LogFileSearch
  filterError?: string
  selection: ReadonlySet<string> | null
}

const noSearch: LogFileSearch = {
  query: '',
  files: null
}

export type Stream = {
  worktree: Worktree
  ready: boolean
  feed: ReturnType<typeof createStore<Feed>>
  setFilter: (filter: LogFileSearch) => void
  setScrolledUp: (scrolledUp: boolean) => void
  loadHistory: (direction: HistoryDirection) => Promise<void>
  returnToLive: () => void
  filesByDirectory: ReadonlyMap<string, Pick<ViewerSettings, 'selectedFiles' | 'disabledFiles'>>
}

type Streams = Partial<Record<LogPaneId, Stream>>
type SavedViewer = Partial<Pick<Worktree, 'logDirectory' | 'viewer'>>
type ReaderStart = {
  saved?: SavedViewer
  restart?: Stream
}

function applyFilter({ feed, worktree }: Stream, filter: LogFileSearch, filterError?: string) {
  const selection = activeLogFiles(worktree.viewer, filter)
  feed.set({
    ...feed.getSnapshot(),
    history: null,
    scrolledUp: false,
    filter,
    filterError,
    selection
  })

  return selection
}

function setTailFiles(pane: LogPaneId, selection: ReadonlySet<string> | null) {
  return invoke<void>('set_tail_files', {
    pane,
    files: selection ? [...selection] : null
  })
}

export function createLogReaders() {
  const streams = createStore<Streams>({})
  const pending = new Map<LogPaneId, Promise<void>>()
  const acceptedFilters = new WeakMap<Stream['feed'], LogFileSearch>()
  let nextId = 0

  // Native starts replace the reader for a pane when they finish. Serialize
  // commands for that pane so an older start can't replace a newer one.
  function enqueue(pane: LogPaneId, action: () => Promise<void>) {
    const previous = pending.get(pane)
    const task = previous ? previous.then(action, action) : action()
    pending.set(pane, task)
    function remove() {
      if (pending.get(pane) === task) {
        pending.delete(pane)
      }
    }

    task.then(remove, remove)
    return task
  }

  function replace(pane: LogPaneId, stream: Stream) {
    streams.set({
      ...streams.getSnapshot(),
      [pane]: stream
    })
  }

  function queueFilter(pane: LogPaneId, stream: Stream, filter: LogFileSearch) {
    const { feed } = stream
    const selection = applyFilter(stream, filter)

    // Serialize with starts/stops, and skip superseded searches while typing.
    void enqueue(pane, async () => {
      if (streams.getSnapshot()[pane]?.feed !== feed || feed.getSnapshot().selection !== selection) {
        return
      }

      try {
        await setTailFiles(pane, selection)
        acceptedFilters.set(feed, filter)
      } catch (error) {
        // A rejected search leaves the previous reader running. Roll back
        // only if a newer query hasn't superseded this one while we waited.
        const current = streams.getSnapshot()[pane]
        if (current?.feed === feed && feed.getSnapshot().filter === filter) {
          applyFilter(current, acceptedFilters.get(feed) ?? noSearch, String(error))
        }
      }
    })
  }

  async function loadHistory(pane: LogPaneId, feed: Stream['feed'], direction: HistoryDirection) {
    const snapshot = feed.getSnapshot()
    if (snapshot.history?.loading || snapshot.status?.kind !== 'watching' || streams.getSnapshot()[pane]?.feed !== feed) {
      return
    }

    let history = snapshot.history
    if (!history || history.live) {
      if (direction === 'newer') {
        return
      }

      history = startHistory(snapshot.status.files, snapshot.selection, snapshot.lines, history?.lines)
    }

    if (direction === 'newer') {
      const next = nextLivePage(history, snapshot.lines)
      if (next.lines !== history.lines || next.live) {
        feed.set({
          ...snapshot,
          history: next
        })

        return
      }

      history = next
    }

    if (!history[direction].size) {
      return
    }

    const loading = {
      ...history,
      loading: direction,
      error: null
    }

    feed.set({
      ...snapshot,
      scrolledUp: false,
      history: loading
    })

    // Do not block reader changes on disk or SSH. A clear, a new selection,
    // or a replaced reader invalidates the response, but live appends do not.
    const current = () => streams.getSnapshot()[pane]?.feed === feed && feed.getSnapshot().history === loading
    try {
      await pending.get(pane)
      while (current() && history[direction].size) {
        const requests = [...history[direction].values()].slice(0, HISTORY_SOURCES)
        const records = await invoke<StreamedLogLine[]>('read_log_history', {
          pane,
          requests,
          newer: direction === 'newer'
        })

        if (!current()) {
          return
        }

        history = mergeHistory(history, direction, requests, records, () => nextId++)
        if (records.length) {
          break
        }
      }
    } catch (error) {
      history = {
        ...history,
        error: String(error)
      }
    }

    if (current()) {
      feed.set({
        ...feed.getSnapshot(),
        // An empty file may receive its first line during the disk read.
        // Don't leave a blank history view covering that live output.
        history: history.lines.length || history.error ? history : null
      })
    }
  }

  async function startReader(pane: LogPaneId, folder: string, { saved, restart }: ReaderStart) {
    // The channel may deliver batches before start_tail resolves. Buffer them
    // directly in the new bounded feed, which has no subscribers yet.
    const feed = createStore<Feed>({
      status: null,
      lines: [],
      history: null,
      scrolledUp: false,
      followRequest: 0,
      filter: noSearch,
      selection: null
    })

    let started = false
    let receivedLines = false
    let earlyFiles: string[] | undefined
    const onUpdate = new Channel<TailUpdate>((update) => {
      const current = streams.getSnapshot()[pane]
      if (started && current?.feed !== feed) {
        return
      }

      // Discard batches already in flight from newly hidden sources before
      // applying the history limit. Status still lists every discovered path.
      const previous = feed.getSnapshot()
      const { selection } = previous
      const accepted = selection ? update.lines.filter((line) => selection.has(line.source)) : update.lines
      const recent = accepted.slice(-HISTORY_LIMIT)
      const receivedAt = receivedLines ? performance.now() : undefined
      const observedAt = Date.now()
      const animateFrom = recent.length - ANIMATED_LINES_PER_UPDATE
      const incoming = recent.map((line, index) => ({
        ...line,
        id: nextId++,
        receivedAt: index >= animateFrom ? receivedAt : undefined,
        observedAt: line.live === true ? observedAt : undefined
      }))

      receivedLines ||= incoming.length > 0
      // Reaching the bottom by scrolling keeps the older pages in place.
      // Only an explicit jump to live should replace the visible window.
      const history = previous.history
      feed.set({
        ...previous,
        status: update.status,
        history: history?.live && incoming.length
          ? {
            ...history,
            lines: history.lines.concat(incoming).slice(-HISTORY_LIMIT)
          }
          : history,
        lines: incoming.length ? previous.lines.concat(incoming).slice(-HISTORY_LIMIT) : previous.lines
      })

      // Only a non-empty scan can establish the baseline for legacy hidden files.
      const files = update.status.kind === 'watching' && update.status.files.length ? update.status.files : undefined
      if (!started) {
        earlyFiles ??= files
      } else if (current) {
        const worktree = restoreFileSelection(current.worktree, files)
        if (!current.ready || worktree !== current.worktree) {
          const next = {
            ...current,
            worktree,
            ready: true
          }

          replace(pane, next)
          if (worktree !== current.worktree) {
            queueFilter(pane, next, previous.filter)
          }
        }
      }
    })

    // The native reader can send its first scan before start_tail resolves.
    // Supply this pane's saved selections keyed by the effective directory.
    const previous = restart?.worktree
    const filesByDirectory = new Map(previous?.root === folder ? restart?.filesByDirectory : undefined)
    if (previous?.root === folder) {
      filesByDirectory.set(previous.logDirectory, previous.viewer)
    } else if (saved?.viewer && saved.logDirectory) {
      filesByDirectory.set(saved.logDirectory, saved.viewer)
    }

    const fileSelections = Object.fromEntries([...filesByDirectory].map(([directory, viewer]) =>
      [directory, viewer.disabledFiles.length ? [] : viewer.selectedFiles]
    ))

    const worktree = await invoke<Worktree>('start_tail', {
      pane,
      folder,
      fileSelections,
      onUpdate
    })

    // Keep controls with the pane. File selections belong to a directory,
    // and two panes watching the same worktree can hide different files.
    const sameWorktree = previous?.root === worktree.root && previous.commonDir === worktree.commonDir
    if (sameWorktree) {
      const files = filesByDirectory.get(worktree.logDirectory) ?? worktree.viewer
      worktree.viewer = {
        ...previous.viewer,
        selectedFiles: files.selectedFiles,
        disabledFiles: files.disabledFiles
      }
    } else if (saved?.viewer && worktree.logDirectory === saved.logDirectory) {
      worktree.viewer = saved.viewer
    }

    const restored = restoreFileSelection(worktree, earlyFiles)
    const selection = activeLogFiles(restored.viewer, noSearch)
    const initial = feed.getSnapshot()
    feed.set({
      ...initial,
      selection,
      lines: selection ? initial.lines.filter((line) => selection.has(line.source)) : initial.lines
    })

    started = true
    const stream: Stream = {
      worktree: restored,
      filesByDirectory,
      ready: feed.getSnapshot().status !== null,
      feed,
      setScrolledUp(scrolledUp) {
        // Scrolling only pauses this pane. Leave its saved follow preference alone.
        const snapshot = feed.getSnapshot()
        if (snapshot.scrolledUp !== scrolledUp && (!snapshot.history || snapshot.history.live)) {
          feed.set({
            ...snapshot,
            scrolledUp
          })
        }
      },
      loadHistory: (direction) => loadHistory(pane, feed, direction),
      returnToLive() {
        const snapshot = feed.getSnapshot()
        feed.set({
          ...snapshot,
          scrolledUp: false,
          followRequest: snapshot.followRequest + 1,
          history: resumeLive(snapshot.history, snapshot.lines)
        })
      },
      setFilter(filter) {
        const current = streams.getSnapshot()[pane]
        if (current?.feed === feed) {
          queueFilter(pane, current, filter)
        }
      }
    }

    replace(pane, stream)
    if (restored !== worktree) {
      await setTailFiles(pane, selection)
    }

    earlyFiles = undefined
  }

  function start(pane: LogPaneId, folder: string, saved?: SavedViewer) {
    return enqueue(pane, () => startReader(pane, folder, {
      saved,
      restart: saved ? undefined : streams.getSnapshot()[pane]
    }))
  }

  async function stopReader(pane: LogPaneId) {
    if (!streams.getSnapshot()[pane]) {
      return
    }

    await invoke('stop_tail', { pane })
    const next = { ...streams.getSnapshot() }
    delete next[pane]
    streams.set(next)
  }

  function stop(pane: LogPaneId) {
    return enqueue(pane, () => stopReader(pane))
  }

  // Include pending starts and check the actual selection when each pane
  // reaches this operation, rather than a stale render-time selection.
  async function reconcile(decide: (worktree: Worktree, status: TailStatus | null) => Promise<'restart' | 'stop' | undefined>) {
    const ids = new Set([...Object.keys(streams.getSnapshot()), ...pending.keys()])
    const results = await Promise.allSettled([...ids].map((pane) => enqueue(pane, async () => {
      const current = streams.getSnapshot()[pane]
      if (!current) {
        return
      }

      const action = await decide(current.worktree, current.feed.getSnapshot().status)
      if (action === 'restart') {
        await startReader(pane, current.worktree.root, { restart: current })
      } else if (action === 'stop') {
        await stopReader(pane)
      }
    })))

    const failure = results.find((result) => result.status === 'rejected')
    if (failure) {
      throw failure.reason
    }
  }

  function updateViewer(pane: LogPaneId, action: ViewerAction) {
    const expected = streams.getSnapshot()[pane]?.feed
    // Keep the paths present at the click, even if a queued write takes time.
    const snapshot = expected?.getSnapshot()
    return enqueue(pane, async () => {
      const stream = streams.getSnapshot()[pane]
      if (!stream || stream.feed !== expected || !snapshot) {
        return
      }

      const { worktree } = stream
      // Resolve toggles after earlier writes finish, using this pane's latest settings.
      const change = resolveViewerChange(worktree.viewer, action, snapshot)
      await invoke('update_viewer_settings', {
        root: worktree.root,
        logDirectory: worktree.logDirectory,
        change
      })

      // The persisted defaults are shared. Each pane keeps its other controls.
      const latest = streams.getSnapshot()[pane]!
      const next = {
        ...latest,
        worktree: {
          ...latest.worktree,
          viewer: applyViewerChange(latest.worktree.viewer, change)
        }
      }

      replace(pane, next)
      if (change.kind === 'files') {
        const { filter } = next.feed.getSnapshot()
        const selection = applyFilter(next, filter)
        await setTailFiles(pane, selection)
        acceptedFilters.set(next.feed, filter)
      }
    })
  }

  function clear(pane: LogPaneId) {
    const feed = streams.getSnapshot()[pane]?.feed
    if (feed) {
      feed.set({
        ...feed.getSnapshot(),
        history: null,
        scrolledUp: false,
        lines: []
      })
    }
  }

  return {
    getSnapshot: streams.getSnapshot,
    subscribe: streams.subscribe,
    start,
    reconcile,
    stop,
    isPending: (pane: LogPaneId) => pending.has(pane),
    updateViewer,
    clear
  }
}

export type LogReaders = ReturnType<typeof createLogReaders>

export function useLogStreams() {
  const [readers] = useState(createLogReaders)
  const streams = useSyncExternalStore(readers.subscribe, readers.getSnapshot)
  return {
    readers,
    streams
  }
}
