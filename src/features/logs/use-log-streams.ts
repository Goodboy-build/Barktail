import { useState, useSyncExternalStore } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'

import type { LogLine, LogPaneId, TailStatus, TailUpdate, ViewerAction, ViewerChange, ViewerSettings, Worktree } from './log-types'

import { createStore } from '@/lib/store'

const HISTORY_LIMIT = 3_000
const ANIMATED_LINES_PER_UPDATE = 12

function resolveViewerChange(viewer: ViewerSettings, action: ViewerAction): ViewerChange {
  switch (action.kind) {
    case 'toggle':
      return {
        kind: action.control,
        enabled: !viewer[action.control]
      }
    case 'toggleFile':
      return {
        kind: 'files',
        names: [action.name],
        enabled: viewer.disabledFiles.includes(action.name)
      }
    default:
      return action
  }
}

function applyViewerChange(viewer: ViewerSettings, change: ViewerChange): ViewerSettings {
  switch (change.kind) {
    case 'follow':
      return {
        ...viewer,
        follow: change.enabled
      }
    case 'wrapLines':
      return {
        ...viewer,
        wrapLines: change.enabled
      }
    case 'sourceDisplay':
      return {
        ...viewer,
        sourceDisplay: change.display
      }
    case 'files': {
      const disabled = new Set(viewer.disabledFiles)
      for (const name of change.names) {
        if (change.enabled) {
          disabled.delete(name)
        } else {
          disabled.add(name)
        }
      }

      return {
        ...viewer,
        disabledFiles: [...disabled]
      }
    }
  }
}

type Feed = {
  status: TailStatus | null
  lines: LogLine[]
}

export type Stream = {
  worktree: Worktree
  ready: boolean
  feed: ReturnType<typeof createStore<Feed>>
  disabledFilesByDirectory: ReadonlyMap<string, string[]>
}

type Streams = Partial<Record<LogPaneId, Stream>>
type SavedViewer = Partial<Pick<Worktree, 'logDirectory' | 'viewer'>>
type ReaderStart = {
  saved?: SavedViewer
  restart?: Stream
}

export function createLogReaders() {
  const streams = createStore<Streams>({})
  const pending = new Map<LogPaneId, Promise<void>>()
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

  async function startReader(pane: LogPaneId, folder: string, { saved, restart }: ReaderStart) {
    // The channel may deliver batches before start_tail resolves. Buffer them
    // directly in the new bounded feed, which has no subscribers yet.
    const feed = createStore<Feed>({
      status: null,
      lines: []
    })

    let started = false
    let receivedLines = false
    const onUpdate = new Channel<TailUpdate>((update) => {
      const current = streams.getSnapshot()[pane]
      if (started && current?.feed !== feed) {
        return
      }

      const recent = update.lines.slice(-HISTORY_LIMIT)
      const receivedAt = receivedLines ? performance.now() : undefined
      const animateFrom = recent.length - ANIMATED_LINES_PER_UPDATE
      const incoming = recent.map((line, index) => ({
        ...line,
        id: nextId++,
        receivedAt: index >= animateFrom ? receivedAt : undefined,
      }))

      receivedLines ||= incoming.length > 0
      const previous = feed.getSnapshot().lines
      feed.set({
        status: update.status,
        lines: incoming.length ? previous.concat(incoming).slice(-HISTORY_LIMIT) : previous
      })

      if (current?.feed === feed && !current.ready) {
        replace(pane, {
          ...current,
          ready: true
        })
      }
    })

    const worktree = await invoke<Worktree>('start_tail', {
      pane,
      folder,
      onUpdate
    })

    // Keep controls with the pane. File selections belong to a directory,
    // and two panes watching the same worktree can hide different files.
    const previous = restart?.worktree
    const sameWorktree = previous?.root === worktree.root && previous.commonDir === worktree.commonDir
    const disabledFilesByDirectory = new Map(sameWorktree ? restart?.disabledFilesByDirectory : undefined)
    if (sameWorktree) {
      disabledFilesByDirectory.set(previous.logDirectory, previous.viewer.disabledFiles)
      worktree.viewer = {
        ...previous.viewer,
        disabledFiles: disabledFilesByDirectory.get(worktree.logDirectory) ?? worktree.viewer.disabledFiles
      }
    } else if (saved?.viewer && worktree.logDirectory === saved.logDirectory) {
      worktree.viewer = saved.viewer
    }

    started = true
    replace(pane, {
      worktree,
      disabledFilesByDirectory,
      ready: feed.getSnapshot().status !== null,
      feed
    })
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
  async function reconcile(decide: (worktree: Worktree) => Promise<'restart' | 'stop' | undefined>) {
    const ids = new Set([...Object.keys(streams.getSnapshot()), ...pending.keys()])
    const results = await Promise.allSettled([...ids].map((pane) => enqueue(pane, async () => {
      const current = streams.getSnapshot()[pane]
      if (!current) {
        return
      }

      const action = await decide(current.worktree)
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
    return enqueue(pane, async () => {
      const stream = streams.getSnapshot()[pane]
      if (!stream || stream.feed !== expected) {
        return
      }

      const { worktree } = stream
      // Resolve toggles after earlier writes finish, using this pane's latest settings.
      const change = resolveViewerChange(worktree.viewer, action)
      await invoke('update_viewer_settings', {
        root: worktree.root,
        logDirectory: worktree.logDirectory,
        change
      })

      // The persisted defaults are shared. Each pane keeps its other controls.
      replace(pane, {
        ...stream,
        ready: stream.feed.getSnapshot().status !== null,
        worktree: {
          ...worktree,
          viewer: applyViewerChange(worktree.viewer, change)
        }
      })
    })
  }

  function clear(pane: LogPaneId) {
    const feed = streams.getSnapshot()[pane]?.feed
    if (feed) {
      feed.set({
        status: feed.getSnapshot().status,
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
