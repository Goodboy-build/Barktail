import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'

import type { Repository, WorktreePreferences, WorktreePreferencesByProject } from './project-types'
import type { SummaryFieldPath } from '@/features/logs/cloud-logging'
import type { LogPaneId, SplitLayout, ViewerAction } from '@/features/logs/log-types'
import type { PaneDropZone } from '@/features/logs/pane-layout'
import type { CloudLogRange, CloudPaneSelection, SavedWorkspace, ViewerChange, WorktreeList, WorktreePreferenceChange } from '@/lib/bindings'

import { useLogStreams } from '@/features/logs/use-log-streams'

import { canOpen, canRefreshAutomatically, needsReconnect } from './project-types'
import { remoteHost } from './remote-path'
import { useCloudProjects } from './use-cloud-projects'
import { cloudSourceSettings, createWorkspacePanes, resolveCloudTimelines } from './workspace-panes'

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
  const { activePane, cloudPanes: cloudSelections, layout, summaryFields } = useSyncExternalStore(panes.subscribe, panes.getSnapshot)
  const activeStream = streams[activePane]
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [worktreePreferences, setWorktreePreferences] = useState<WorktreePreferencesByProject>({})
  const [starting, setStarting] = useState(true)
  const cloud = useCloudProjects(suspendRefresh)
  const cloudPanes = useMemo(() => resolveCloudTimelines(cloudSelections, cloud.projects), [cloudSelections, cloud.projects])
  const { restore: restoreCloudProjects, checkConnections: checkCloudConnections } = cloud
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
        restoreCloudProjects(saved.cloudProjects)
        // Check saved access independently of the first paint and Git readers.
        void checkCloudConnections()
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
  }, [panes, restoreCloudProjects, checkCloudConnections])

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

    if (cloudPanes?.[activePane] || next.commonDir !== activeStream?.worktree.commonDir || next.initialRoot !== activeStream.worktree.root || canRetryStream()) {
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
    if (cloudPanes?.[activePane] || repositoryId !== activeStream?.worktree.commonDir || root !== activeStream.worktree.root || readers.isPending(activePane)
      || canRetryStream()) {
      void runAction(() => panes.select(activePane, root))
    }
  }

  function openSplit(root: string, direction: SplitLayout) {
    void runAction(() => panes.split(root, direction))
  }

  function cloudSource(projectId: string, viewName: string | null) {
    const settings = cloudSourceSettings(cloud.getSnapshot().projects, projectId, viewName)
    if (settings) {
      return {
        projectId,
        viewName,
        range: 'day',
        viewer: settings.viewer
      } satisfies CloudPaneSelection
    }
  }

  async function selectCloud(projectId: string, viewName: string | null) {
    const source = cloudSource(projectId, viewName)
    if (source) {
      await panes.selectCloud(panes.getSnapshot().activePane, source)
    }
  }

  function openCloudSplit(projectId: string, viewName: string | null, direction: SplitLayout) {
    const source = cloudSource(projectId, viewName)
    if (source) {
      void runAction(() => panes.splitCloud(source, direction))
    }
  }

  function setCloudViewer(pane: LogPaneId, change: Exclude<ViewerChange, { kind: 'files' }>) {
    void runAction(async () => {
      if (change.kind !== 'showTimeline') {
        await panes.setCloudViewer(pane, change)
        return
      }

      const source = panes.getSnapshot().cloudPanes?.[pane]
      if (source) {
        await Promise.all([
          panes.activate(pane),
          cloud.setTimelineVisibility(source.projectId, source.viewName, change.enabled)
        ])
      }
    })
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
    changeCloudView: (projectId: string, oldName: string, viewName: string | null) =>
      panes.changeCloudView(projectId, oldName, viewName, viewName === null ? cloudSource(projectId, null)?.viewer : undefined),
    clearPane: readers.clear,
    clearError: () => setError(''),
    closePane: (id: LogPaneId) => void runAction(() => panes.close(id)),
    cloud,
    cloudPanes,
    error,
    forgetCloud: panes.forgetCloud,
    getViewerDefaults: panes.getViewerDefaults,
    layout,
    movePane: (source: LogPaneId, target: LogPaneId, zone: PaneDropZone) => void runAction(() => panes.move(source, target, zone)),
    openSplit,
    openCloudSplit,
    pinWorktree,
    refreshWorktrees,
    remoteActivityFailed,
    removeRepository,
    repositories,
    resizeSplit: (id: string, percent: number) => void runAction(() => panes.resize(id, percent)),
    runDialogAction,
    saveViewerDefaults: panes.saveViewerDefaults,
    saveWorktreePreferences,
    selectCloud,
    selectWorktree,
    setCloudRange: (id: LogPaneId, range: CloudLogRange) => void runAction(() => panes.setCloudRange(id, range)),
    setCloudSummaryField: (projectId: string, viewName: string | null, path: SummaryFieldPath, enabled: boolean) => void runAction(() => cloud.setSummaryField(projectId, viewName, path, enabled)),
    toggleCloudTraceGrouping: (projectId: string, viewName: string) => void runAction(() => cloud.toggleTraceGrouping(projectId, viewName)),
    setCloudViewer,
    setSummaryField: (id: LogPaneId, path: SummaryFieldPath, enabled: boolean) => void runAction(() => panes.setSummaryField(id, path, enabled)),
    refreshDirectories: panes.refreshDirectories,
    starting,
    streams,
    summaryFields,
    worktreePreferences,
  }
}

export type Workspace = ReturnType<typeof useWorkspace>
