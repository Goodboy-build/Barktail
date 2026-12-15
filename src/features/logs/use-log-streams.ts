import { useCallback, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'

import type { LogLine, LogPaneId, TailStatus, TailUpdate, ViewerChange, ViewerSettings, Worktree } from './log-types'

const HISTORY_LIMIT = 3_000
const ANIMATED_LINES_PER_UPDATE = 12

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

type Stream = { worktree: Worktree
  status: TailStatus | null
  lines: LogLine[] }

export function useLogStreams() {
  const [streams, setStreams] = useState<Partial<Record<LogPaneId, Stream>>>({})
  const channels = useRef(new Map<LogPaneId, Channel<TailUpdate>>())
  const nextId = useRef(0)

  const start = useCallback(async (pane: LogPaneId, folder: string, saved?: Partial<Pick<Worktree, 'logDirectory' | 'viewer'>>) => {
    // The reader can deliver its first batch before the start command resolves.
    const pending: TailUpdate[] = []
    let started = false
    let receivedLines = false

    function receiveUpdate(update: TailUpdate) {
      const recentLines = update.lines.slice(-HISTORY_LIMIT)
      const receivedAt = receivedLines ? performance.now() : undefined
      const animateFrom = recentLines.length - ANIMATED_LINES_PER_UPDATE
      const incoming = recentLines.map((line, index) => ({
        ...line,
        id: nextId.current++,
        receivedAt: index >= animateFrom ? receivedAt : undefined,
      }))

      if (incoming.length > 0) {
        receivedLines = true
      }

      setStreams((current) => {
        const stream = current[pane]
        if (!stream) {
          return current
        }

        const lines = incoming.length ? [...stream.lines, ...incoming].slice(-HISTORY_LIMIT) : stream.lines
        return {
          ...current,
          [pane]: {
            ...stream,
            status: update.status,
            lines
          }
        }
      })
    }

    const onUpdate = new Channel<TailUpdate>((update) => {
      if (!started) {
        pending.push(update)
      } else if (channels.current.get(pane) === onUpdate) {
        receiveUpdate(update)
      }
    })

    const next = await invoke<Worktree>('start_tail', {
      pane,
      folder,
      onUpdate
    })

    if (saved?.viewer && next.logDirectory === saved.logDirectory) {
      next.viewer = saved.viewer
    }

    channels.current.set(pane, onUpdate)
    setStreams((current) => ({
      ...current,
      [pane]: {
        worktree: next,
        status: null,
        lines: []
      }
    }))

    started = true
    for (const update of pending) {
      receiveUpdate(update)
    }

    pending.length = 0
    return next
  }, [])

  const stop = useCallback(async (pane: LogPaneId) => {
    await invoke('stop_tail', { pane })
    channels.current.delete(pane)
    setStreams((current) => {
      const next = { ...current }
      delete next[pane]
      return next
    })
  }, [])

  async function updateViewer(pane: LogPaneId, change: ViewerChange) {
    const worktree = streams[pane]?.worktree
    if (!worktree) {
      return
    }

    const { root, logDirectory } = worktree
    await invoke('update_viewer_settings', {
      root,
      logDirectory,
      change
    })

    // Panes on the same worktree share saved defaults and keep their current controls independent.
    const next = {
      ...worktree,
      viewer: applyViewerChange(worktree.viewer, change)
    }

    setStreams((current) => {
      const stream = current[pane]
      if (stream?.worktree !== worktree) {
        return current
      }

      return {
        ...current,
        [pane]: {
          ...stream,
          worktree: next
        }
      }
    })

    return next
  }

  function clear(pane: LogPaneId) {
    setStreams((current) => {
      const stream = current[pane]
      return stream
        ? {
          ...current,
          [pane]: {
            ...stream,
            lines: []
          }
        }
        : current
    })
  }

  return {
    streams,
    start,
    stop,
    updateViewer,
    clear
  }
}
