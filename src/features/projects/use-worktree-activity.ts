import { useEffect, useEffectEvent, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { Repository, WorktreeActivity } from './project-types'

const REFRESH_INTERVAL = 10_000

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

export type ActivityByRoot = Partial<Record<string, WorktreeActivity>>

/** Logs that changed within a day count as recently active. */
export function isRecentlyActive(now: number, activity?: WorktreeActivity) {
  return activity?.logsChangedAt != null && now - activity.logsChangedAt < DAY
}

/** Reads each worktree's Git state and log age, and keeps them fresh while Barktail is visible. */
export function useWorktreeActivity(repositories: Repository[]) {
  const [activity, setActivity] = useState<ActivityByRoot>({})
  const [checkedAt, setCheckedAt] = useState(() => Date.now())
  const available = repositories.filter((repository) => !repository.unavailable)
  const worktreeKey = available
    .map(({ commonDir, worktrees }) => [commonDir, ...worktrees.map((entry) => entry.root)].join('\n'))
    .join('\0')

  const read = useEffectEvent(async () => {
    const results = await Promise.all(available.map(({ commonDir }) =>
      invoke<WorktreeActivity[]>('worktree_activity', { commonDir }).catch(() => [])))
    return Object.fromEntries(results.flat().map((entry) => [entry.root, entry]))
  })

  useEffect(() => {
    let cancelled = false
    let reading = false

    async function refresh() {
      if (reading || document.hidden) {
        return
      }
      reading = true
      try {
        const next = await read()
        if (cancelled) {
          return
        }
        setActivity(next)
        setCheckedAt(Date.now())
      } finally {
        reading = false
      }
    }

    void refresh()
    const timer = window.setInterval(refresh, REFRESH_INTERVAL)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [worktreeKey])

  return { activity, checkedAt }
}
