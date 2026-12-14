import { useEffect, useEffectEvent, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { Repository, WorktreeActivity } from './project-types'

const REFRESH_INTERVAL = 10_000

export const MINUTE = 60_000
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

export type ActivityByRoot = Partial<Record<string, WorktreeActivity>>

interface ActivityState {
  activity: ActivityByRoot
  /** Repositories whose last read failed, by common dir. */
  failed: string[]
}

/** Logs that changed within a day count as recently active. */
export function isRecentlyActive(now: number, activity?: WorktreeActivity) {
  return activity?.logsChangedAt != null && now - activity.logsChangedAt < DAY
}

/** A worktree is clean once Git reports nothing uncommitted, untracked or unpushed. */
export function isClean(activity?: WorktreeActivity) {
  const git = activity?.git
  return !!git && git.staged + git.unstaged + git.untracked + git.conflicted + git.unpushed === 0
}

/** Reads each worktree's Git state and log age, and keeps them fresh while Barktail is visible. */
export function useWorktreeActivity(repositories: Repository[]) {
  const [state, setState] = useState<ActivityState>({ activity: {}, failed: [] })
  const [checkedAt, setCheckedAt] = useState(() => Date.now())
  const available = repositories.filter((repository) => !repository.unavailable)
  const worktreeKey = available
    .map(({ commonDir, worktrees }) => [commonDir, ...worktrees.map((entry) => entry.root)].join('\n'))
    .join('\0')

  const read = useEffectEvent(() => Promise.all(available.map(async (repository) => ({
    repository,
    entries: await invoke<WorktreeActivity[]>('worktree_activity', { commonDir: repository.commonDir }).catch(() => null)
  }))))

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
        // A failed read keeps the repository's last known state instead of dropping its rows.
        setState((previous) => ({
          activity: Object.fromEntries(next.flatMap(({ repository, entries }) => entries
            ? entries.map((entry) => [entry.root, entry])
            : repository.worktrees.flatMap((entry) => {
              const known = previous.activity[entry.root]
              return known ? [[entry.root, known]] : []
            }))),
          failed: next.flatMap(({ repository, entries }) => entries ? [] : [repository.commonDir])
        }))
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

  return { ...state, checkedAt }
}
