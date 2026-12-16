import { useEffect, useEffectEvent, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

import type { ActivityByRoot, WorktreeActivity } from './sidebar-types'
import type { Repository } from '@/features/projects/project-types'

import { canRefreshAutomatically } from '@/features/projects/project-types'
import { remoteHost } from '@/features/projects/remote-path'

// A Git call that never answers must not hold back every later refresh.
const READ_TIMEOUT_MS = 30_000
// Only local repositories block startup. SSH checks may need to install an agent.
const FIRST_READ_TIMEOUT_MS = 5_000

type ActivityState = {
  loaded: boolean
  activity: ActivityByRoot
  failed: string[]
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Git took too long to answer')), timeoutMs)
    promise.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

export function createActivityLookup() {
  // Each successful listing supplies a new repository object. Reuse its check
  // when another project finishes refreshing, even if this read is still pending.
  const checks = new WeakMap<Repository, Promise<WorktreeActivity[]>>()
  return (repository: Repository, firstRead: boolean) => {
    if (repository.unavailable || !canRefreshAutomatically(repository)) {
      return null
    }

    const existing = checks.get(repository)
    if (existing) {
      return existing
    }

    const check = withTimeout(
      invoke<WorktreeActivity[]>('worktree_activity', { commonDir: repository.commonDir }),
      firstRead && !remoteHost(repository.commonDir) ? FIRST_READ_TIMEOUT_MS : READ_TIMEOUT_MS
    )

    checks.set(repository, check)
    return check
  }
}

export function useWorktreeActivity(repositories: Repository[], onRemoteFailure: (repository: Repository, message: string) => void) {
  const [lookup] = useState(createActivityLookup)
  const [state, setState] = useState<ActivityState>({
    loaded: false,
    activity: {},
    failed: []
  })

  const [checkedAt, setCheckedAt] = useState(() => Date.now())
  const read = useEffectEvent((repository: Repository) => lookup(repository, !state.loaded))
  const reportFailure = useEffectEvent(onRemoteFailure)

  useEffect(() => {
    let cancelled = false

    async function check(repository: Repository) {
      try {
        return {
          repository,
          entries: await read(repository)
        }
      } catch (error) {
        if (!cancelled && remoteHost(repository.commonDir)) {
          reportFailure(repository, String(error))
        }

        return {
          repository,
          entries: null
        }
      }
    }

    void Promise.all(repositories.map(check)).then((next) => {
      if (cancelled) {
        return
      }

      setState((previous) => ({
        loaded: true,
        activity: Object.fromEntries(next.flatMap(({ repository, entries }) => entries
          ? entries.map((entry) => [entry.root, entry])
          : repository.worktrees.flatMap((entry) => {
            const known = previous.activity[entry.root]
            return known ? [[entry.root, known]] : []
          }))),
        failed: next.flatMap(({ repository, entries }) => entries || remoteHost(repository.commonDir) ? [] : [repository.commonDir])
      }))

      setCheckedAt(Date.now())
    })

    return () => {
      cancelled = true
    }
  }, [repositories])

  return {
    ...state,
    checkedAt
  }
}
