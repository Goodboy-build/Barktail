import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'

import type { Repository, WorktreePreferences, WorktreePreferencesByProject } from './project-types'
import type { LogPaneId, SplitLayout, ViewerAction } from '@/features/logs/log-types'
import type { PaneDropZone } from '@/features/logs/pane-layout'
import type { SavedWorkspace, WorktreeList, WorktreePreferenceChange } from '@/lib/bindings'

import { useLogStreams } from '@/features/logs/use-log-streams'

import { canOpen, canRefreshAutomatically, needsReconnect } from './project-types'
import { remoteHost } from './remote-path'
import { createWorkspacePanes } from './workspace-panes'

async function refreshRepository(repository: Repository): Promise<Repository> {
  try {
    const listing = await invoke<WorktreeList>('list_worktrees', { commonDir: repository.commonDir })
    return {
      ...repository,
      ...listing,
      sshUser: listing.sshUser ?? repository.sshUser,
      restoring: false,
      unavailable: null,
      activityError: undefined
    }
  } catch (error) {
    return {
      ...repository,
      restoring: false,
      unavailable: String(error)
    }
  }
}

export function useWorkspace(suspendRefresh: boolean) {
  const { readers, streams } = useLogStreams()
  const [panes] = useState(() => createWorkspacePanes(readers))
  const { activePane, layout } = useSyncExternalStore(panes.subscribe, panes.getSnapshot)
  const activeStream = streams[activePane]
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [worktreePreferences, setWorktreePreferences] = useState<WorktreePreferencesByProject>({})
  const [starting, setStarting] = useState(true)
  const [dialogBusy, setDialogBusy] = useState(false)
  const [error, setError] = useState('')
  const refreshes = useRef(new Map<string, { target: Repository, manual: boolean }>())

  useEffect(() => {
    let cancelled = false
    async function restore() {
      try {
        const saved = await invoke<SavedWorkspace>('load_workspace')
        if (cancelled) {
          return
        }

        const repositories = saved.repositories.map((project) =>
          remoteHost(project.commonDir) && !project.unavailable
            ? {
              ...project,
              restoring: true
            }
            : project
        )

        setRepositories(repositories)
        setWorktreePreferences(saved.worktreePreferences)

        await panes.restore({
          ...saved,
          repositories
        })
      } catch (error) {
        if (!cancelled) {
          setError(error instanceof Error ? error.message : String(error))
        }
      } finally {
        if (!cancelled) {
          setStarting(false)
        }
      }
    }

    void restore()
    return () => {
      cancelled = true
    }
  }, [panes])

  const runAction = useCallback(async (action: () => Promise<void>) => {
    setError('')
    try {
      await action()
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    }
  }, [])

  async function runDialogAction(action: () => Promise<void>) {
    setDialogBusy(true)
    try {
      await runAction(action)
    } finally {
      setDialogBusy(false)
    }
  }

  function canRetryStream() {
    return activeStream && remoteHost(activeStream.worktree.commonDir) !== null
      && activeStream.feed.getSnapshot().status?.kind === 'unavailable'
  }

  async function addOpenedRepository(next: Repository) {
    refreshes.current.delete(next.commonDir)
    setRepositories((current) =>
      current.some((entry) => entry.commonDir === next.commonDir)
        ? current.map((entry) => entry.commonDir === next.commonDir ? next : entry)
        : [...current, next],
    )

    if (next.commonDir !== activeStream?.worktree.commonDir || next.initialRoot !== activeStream.worktree.root || canRetryStream()) {
      await panes.select(activePane, next.initialRoot)
    }

    await panes.restoreRemote(next)
  }

  function addRepository() {
    void runDialogAction(async () => {
      const folder = await open({
        directory: true,
        multiple: false,
        title: 'Add a Git repository'
      })

      if (folder === null) {
        return
      }

      await addOpenedRepository(await invoke<Repository>('open_repository', { folder }))
    })
  }

  function removeRepository(repositoryId: string) {
    void runAction(async () => {
      await invoke('remove_repository', { commonDir: repositoryId })
      refreshes.current.delete(repositoryId)
      panes.forgetRemote(repositoryId)
      setRepositories((current) => current.filter((entry) => entry.commonDir !== repositoryId))
      await panes.stopMatching((worktree) => worktree.commonDir === repositoryId)
    })
  }

  function selectWorktree(repositoryId: string, root: string) {
    if (repositoryId !== activeStream?.worktree.commonDir || root !== activeStream.worktree.root || readers.isPending(activePane)
      || canRetryStream()) {
      void runAction(() => panes.select(activePane, root))
    }
  }

  async function saveWorktreePreferences(commonDir: string, root: string, change: WorktreePreferenceChange) {
    const saved = await invoke<WorktreePreferences>('save_worktree_preferences', {
      commonDir,
      root,
      change
    })

    setWorktreePreferences((current) => ({
      ...current,
      [commonDir]: {
        ...current[commonDir],
        [root]: saved
      },
    }))
  }

  function pinWorktree(commonDir: string, root: string, pinned: boolean) {
    void runAction(() => saveWorktreePreferences(commonDir, root, {
      kind: 'pin',
      pinned
    }))
  }

  function remoteActivityFailed(repository: Repository, message: string) {
    // A check started before removal or reconnection cannot take the new
    // connection offline. Also discard any older focus refresh still running.
    const request = refreshes.current.get(repository.commonDir)
    if (!repositories.includes(repository) || (request?.target === repository && request.manual)) {
      return
    }

    if (request?.target === repository) {
      refreshes.current.delete(repository.commonDir)
    }

    setRepositories((current) => current.map((entry) => entry === repository
      ? {
        ...entry,
        activityError: message
      }
      : entry))
  }

  function refreshWorktrees(repositoryId: string) {
    refreshRepositories(repositories.filter((entry) => entry.commonDir === repositoryId), true)
  }

  function refreshRepositories(targets: Repository[], manual = false) {
    for (const target of targets) {
      const id = target.commonDir
      const current = refreshes.current.get(id)
      if (current) {
        // A user can request a refresh while a focus refresh is already pending.
        current.manual ||= manual
        continue
      }

      const request = {
        target,
        manual
      }

      refreshes.current.set(id, request)
      const reconnect = needsReconnect(target)
      if (reconnect) {
        setRepositories((current) => current.map((entry) => entry === target
          ? {
            ...entry,
            restoring: true
          }
          : entry))
      }

      void runAction(async () => {
        try {
          const project = await refreshRepository(target)
          if (refreshes.current.get(id) !== request) {
            return
          }

          setRepositories((current) => current.map((entry) => entry.commonDir === id ? project : entry))
          if (!project.unavailable) {
            if (!target.restoring) {
              const available = new Set(project.worktrees.filter(canOpen).map((entry) => entry.root))
              await panes.stopMatching((worktree) => worktree.commonDir === id && !available.has(worktree.root))
            }

            await panes.restoreRemote(project, reconnect)
          }
        } finally {
          if (refreshes.current.get(id) === request) {
            refreshes.current.delete(id)
          }
        }
      })
    }
  }

  const refreshOnFocus = useEffectEvent(() => refreshRepositories(repositories.filter(canRefreshAutomatically)))
  const restoreRemotes = useEffectEvent(() => refreshRepositories(repositories.filter((project) => project.restoring && !needsReconnect(project))))

  useEffect(() => {
    if (suspendRefresh) {
      return
    }

    // The first resume is after the local workspace has been revealed.
    restoreRemotes()
    const refresh = () => refreshOnFocus()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [suspendRefresh])

  return {
    activatePane: (id: LogPaneId) => void runAction(() => panes.activate(id)),
    activePane,
    activeStream,
    addRemoteRepository: (repository: Repository) => void runDialogAction(() => addOpenedRepository(repository)),
    addRepository,
    dialogBusy,
    changePaneViewer: (id: LogPaneId, action: ViewerAction) => void runAction(() => panes.changeViewer(id, action)),
    clearPane: readers.clear,
    clearError: () => setError(''),
    closePane: (id: LogPaneId) => void runAction(() => panes.close(id)),
    error,
    layout,
    movePane: (source: LogPaneId, target: LogPaneId, zone: PaneDropZone) => void runAction(() => panes.move(source, target, zone)),
    openSplit: (root: string, direction: SplitLayout) => void runAction(() => panes.split(root, direction)),
    pinWorktree,
    refreshWorktrees,
    remoteActivityFailed,
    removeRepository,
    repositories,
    resizeSplit: (id: string, percent: number) => void runAction(() => panes.resize(id, percent)),
    runDialogAction,
    saveWorktreePreferences,
    selectWorktree,
    refreshDirectories: panes.refreshDirectories,
    starting,
    streams,
    worktreePreferences,
  }
}

export type Workspace = ReturnType<typeof useWorkspace>
