import { useEffect, useEffectEvent, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { Repository } from '@/features/projects/project-types'
import type { WorktreeActivity } from './sidebar-types'

const REFRESH_INTERVAL_MS = 10_000
// A Git call that never answers must not hold back every later refresh.
const READ_TIMEOUT_MS = 30_000

export type ActivityByRoot = Partial<Record<string, WorktreeActivity>>

type ActivityState = {
  activity: ActivityByRoot
  /** Repositories whose last read failed, by common dir. */
  failed: string[]
}

function withTimeout<T>(promise: Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('Git took too long to answer')), READ_TIMEOUT_MS)
    promise.then(resolve, reject).finally(() => window.clearTimeout(timer))
  })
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
    entries: await withTimeout(invoke<WorktreeActivity[]>('worktree_activity', { commonDir: repository.commonDir }))
      .catch(() => null)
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
    const timer = window.setInterval(refresh, REFRESH_INTERVAL_MS)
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
