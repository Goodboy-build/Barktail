import { useCallback, useRef, useState } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import type { LogLine, TailStatus, TailUpdate, ViewerChange, ViewerSettings, Worktree } from './log-types'

const HISTORY_LIMIT = 3_000
const ANIMATED_LINES_PER_UPDATE = 12

export function useLogStream() {
  const [worktree, setWorktree] = useState<Worktree | null>(null)
  const [status, setStatus] = useState<TailStatus | null>(null)
  const [lines, setLines] = useState<LogLine[]>([])
  const activeChannel = useRef<Channel<TailUpdate> | null>(null)
  const nextId = useRef(0)

  const start = useCallback(async (folder: string) => {
    // The reader can deliver its first batch before the start command resolves.
    const pending: TailUpdate[] = []
    let started = false
    let receivedLines = false

    function receiveUpdate(update: TailUpdate) {
      setStatus(update.status)
      if (update.lines.length === 0) return

      const recentLines = update.lines.slice(-HISTORY_LIMIT)
      const receivedAt = receivedLines ? performance.now() : undefined
      const animateFrom = recentLines.length - ANIMATED_LINES_PER_UPDATE
      const incoming = recentLines.map((line, index) => ({
        ...line,
        id: nextId.current++,
        receivedAt: index >= animateFrom ? receivedAt : undefined,
      }))
      receivedLines = true
      setLines((current) => [...current, ...incoming].slice(-HISTORY_LIMIT))
    }

    const onUpdate = new Channel<TailUpdate>((update) => {
      if (!started) pending.push(update)
      else if (activeChannel.current === onUpdate) receiveUpdate(update)
    })

    const next = await invoke<Worktree>('start_tail', { folder, onUpdate })
    activeChannel.current = onUpdate
    setWorktree(next)
    setStatus(null)
    setLines([])
    started = true
    for (const update of pending) receiveUpdate(update)
    pending.length = 0
  }, [])

  const stop = useCallback(async () => {
    await invoke('stop_tail')
    activeChannel.current = null
    setWorktree(null)
    setStatus(null)
    setLines([])
  }, [])

  async function updateViewer(change: ViewerChange) {
    if (!worktree) return
    const { root, logDirectory } = worktree
    const viewer = await invoke<ViewerSettings>('update_viewer_settings', { root, logDirectory, change })
    setWorktree((current) =>
      current?.root === root && current.logDirectory === logDirectory ? { ...current, viewer } : current,
    )
  }

  return { worktree, status, lines, start, stop, updateViewer, clear: () => setLines([]) }
}
