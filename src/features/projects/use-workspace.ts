import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'

import type { LogPaneId, SplitLayout, ViewerChange, Worktree } from '@/features/logs/log-types'

import { firstPane, newLayoutId, type PaneDropZone, type PaneLayout, removePane, replaceNode, splitPane, swapPanes } from '@/features/logs/pane-layout'
import { useLogStreams } from '@/features/logs/use-log-streams'

import { canOpen, type Repository, type WorktreeEntry, type WorktreePreferences, type WorktreePreferencesByProject } from './project-types'

type Selection = Pick<Worktree, 'commonDir' | 'root'> & Partial<Pick<Worktree, 'logDirectory' | 'viewer'>>

type WorkspaceView = {
  layout: PaneLayout
  activePane: LogPaneId
  panes: Record<LogPaneId, Selection | null>
}

type SavedWorkspace = {
  repositories: Repository[]
  selection: Selection | null
  view: WorkspaceView | null
  worktreePreferences: WorktreePreferencesByProject
}

const initialView: WorkspaceView = {
  layout: {
    kind: 'pane',
    id: 'first'
  },
  activePane: 'first',
  panes: { first: null },
}

type WorktreePreferenceChange =
  | { kind: 'rename'
    name: string | null }
  | { kind: 'pin'
    pinned: boolean }

function selectionFor(worktree: Worktree): Selection {
  const { commonDir, root, logDirectory, viewer } = worktree
  return {
    commonDir,
    root,
    logDirectory,
    viewer
  }
}

function isAvailable(repositories: Repository[], selection: Selection) {
  return repositories.some((project) => project.commonDir === selection.commonDir
    && !project.unavailable
    && project.worktrees.some((entry) => entry.root === selection.root && canOpen(entry)))
}

function initialSelection({ repositories, selection }: SavedWorkspace) {
  if (selection && isAvailable(repositories, selection)) {
    return selection
  }

  const available = repositories.find((entry) => entry.initialRoot)
  return available?.initialRoot
    ? {
      commonDir: available.commonDir,
      root: available.initialRoot
    }
    : null
}

async function refreshRepository(repository: Repository): Promise<Repository> {
  try {
    const worktrees = await invoke<WorktreeEntry[]>('list_worktrees', { commonDir: repository.commonDir })
    return {
      ...repository,
      worktrees,
      unavailable: null
    }
  } catch (error) {
    return {
      ...repository,
      unavailable: String(error)
    }
  }
}

export function useWorkspace(suspendRefresh: boolean) {
  const { streams, start, stop, updateViewer, clear } = useLogStreams()
  const [view, setView] = useState(initialView)
  const { activePane, layout } = view
  const activeStream = streams[activePane]
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [worktreePreferences, setWorktreePreferences] = useState<WorktreePreferencesByProject>({})
  const [starting, setStarting] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    async function restore() {
      try {
        const saved = await invoke<SavedWorkspace>('load_workspace')
        if (cancelled) {
          return
        }

        setRepositories(saved.repositories)
        setWorktreePreferences(saved.worktreePreferences)

        const next = saved.view ?? {
          ...initialView,
          panes: { first: initialSelection(saved) }
        }

        const restored: WorkspaceView = {
          ...next,
          panes: {}
        }

        const results = await Promise.allSettled(Object.entries(next.panes).map(async ([pane, selection]) => {
          restored.panes[pane] = null
          if (!selection || !isAvailable(saved.repositories, selection)) {
            return
          }

          restored.panes[pane] = selectionFor(await start(pane, selection.root, selection))
        }))

        if (cancelled) {
          return
        }

        setView(restored)
        const failure = results.find((result) => result.status === 'rejected')
        if (failure) {
          throw failure.reason
        }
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
  }, [start])

  const runAction = useCallback(async (action: () => Promise<void>) => {
    if (starting || busyRef.current) {
      return
    }

    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [starting])

  async function saveView(next: WorkspaceView) {
    setView(next)
    await invoke('save_workspace_view', { view: next })
  }

  function savePane(pane: LogPaneId, selection: Selection | null) {
    return saveView({
      ...view,
      panes: {
        ...view.panes,
        [pane]: selection
      }
    })
  }

  function addRepository() {
    void runAction(async () => {
      const folder = await open({
        directory: true,
        multiple: false,
        title: 'Add a Git repository'
      })

      if (folder === null) {
        return
      }

      const next = await invoke<Repository>('open_repository', { folder })
      setRepositories((current) =>
        current.some((entry) => entry.commonDir === next.commonDir)
          ? current.map((entry) => entry.commonDir === next.commonDir ? next : entry)
          : [...current, next],
      )

      if (next.initialRoot) {
        if (next.commonDir !== activeStream?.worktree.commonDir || next.initialRoot !== activeStream.worktree.root) {
          const worktree = await start(activePane, next.initialRoot)
          await savePane(activePane, selectionFor(worktree))
        }
      } else if (activeStream) {
        await stop(activePane)
        await savePane(activePane, null)
      }
    })
  }

  function removeRepository(repositoryId: string) {
    void runAction(async () => {
      await invoke('remove_repository', { commonDir: repositoryId })
      setRepositories((current) => current.filter((entry) => entry.commonDir !== repositoryId))

      const panes = { ...view.panes }
      for (const [pane, stream] of Object.entries(streams)) {
        if (stream?.worktree.commonDir !== repositoryId) {
          continue
        }

        await stop(pane)
        panes[pane] = null
      }

      await saveView({
        ...view,
        panes
      })
    })
  }

  function selectWorktree(repositoryId: string, root: string) {
    if (repositoryId !== activeStream?.worktree.commonDir || root !== activeStream.worktree.root) {
      void runAction(async () => {
        const worktree = await start(activePane, root)
        await savePane(activePane, selectionFor(worktree))
      })
    }
  }

  function activatePane(pane: LogPaneId) {
    if (pane === activePane) {
      return
    }

    void runAction(() => saveView({
      ...view,
      activePane: pane
    }))
  }

  function openSplit(root: string, nextLayout: SplitLayout) {
    void runAction(async () => {
      const pane = newLayoutId()
      const worktree = await start(pane, root)
      await saveView({
        ...view,
        layout: replaceNode(layout, activePane, (target) => splitPane(target, pane, nextLayout)),
        activePane: pane,
        panes: {
          ...view.panes,
          [pane]: selectionFor(worktree)
        },
      })
    })
  }

  function closePane(pane: LogPaneId) {
    const remaining = removePane(layout, pane)
    if (!remaining) {
      return
    }

    void runAction(async () => {
      if (streams[pane]) {
        await stop(pane)
      }

      const panes = { ...view.panes }
      delete panes[pane]
      await saveView({
        layout: remaining,
        activePane: pane === activePane ? firstPane(remaining) : activePane,
        panes,
      })
    })
  }

  function movePane(source: LogPaneId, target: LogPaneId, zone: PaneDropZone) {
    if (source === target || !Object.hasOwn(view.panes, source) || !Object.hasOwn(view.panes, target)) {
      return
    }

    void runAction(async () => {
      if (zone === 'center') {
        await saveView({
          ...view,
          layout: swapPanes(layout, source, target)
        })

        return
      }

      const remaining = removePane(layout, source)
      if (!remaining) {
        return
      }

      const direction = zone === 'top' || zone === 'bottom' ? 'stacked' : 'side-by-side'
      const before = zone === 'top' || zone === 'left'
      await saveView({
        ...view,
        layout: replaceNode(remaining, target, (node) => splitPane(node, source, direction, before))
      })
    })
  }

  function resizeSplit(id: string, percent: number) {
    void runAction(() => saveView({
      ...view,
      layout: replaceNode(layout, id, (node) => node.kind === 'split'
        ? {
          ...node,
          percent
        }
        : node),
    }))
  }

  function changePaneViewer(pane: LogPaneId, change: ViewerChange) {
    void runAction(async () => {
      const worktree = await updateViewer(pane, change)
      if (worktree) {
        await saveView({
          ...view,
          activePane: pane,
          panes: {
            ...view.panes,
            [pane]: selectionFor(worktree)
          }
        })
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

  function refreshWorktrees(repositoryId?: string) {
    const targets = repositoryId ? repositories.filter((entry) => entry.commonDir === repositoryId) : repositories
    if (targets.length === 0) {
      return
    }

    void runAction(async () => {
      const results = await Promise.all(targets.map(refreshRepository))
      const refreshed = new Map(results.map((entry) => [entry.commonDir, entry]))
      const panes = { ...view.panes }
      let stopped = false
      for (const [pane, stream] of Object.entries(streams)) {
        const worktree = stream?.worktree
        if (!worktree) {
          continue
        }

        const project = refreshed.get(worktree.commonDir)
        if (!project || project.unavailable) {
          continue
        }

        const stillAvailable = project.worktrees.some((entry) => entry.root === worktree.root && canOpen(entry))
        if (!stillAvailable) {
          await stop(pane)
          panes[pane] = null
          stopped = true
        }
      }

      setRepositories((current) => current.map((entry) => refreshed.get(entry.commonDir) ?? entry))
      if (stopped) {
        await saveView({
          ...view,
          panes
        })
      }
    })
  }

  const refreshOnFocus = useEffectEvent(() => refreshWorktrees())

  useEffect(() => {
    if (suspendRefresh) {
      return
    }

    const refresh = () => refreshOnFocus()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [suspendRefresh])

  return {
    activatePane,
    activePane,
    activeStream,
    addRepository,
    busy: starting || busy,
    changePaneViewer,
    clearPane: clear,
    clearError: () => setError(''),
    closePane,
    error,
    layout,
    movePane,
    openSplit,
    pinWorktree,
    refreshWorktrees,
    removeRepository,
    repositories,
    resizeSplit,
    runAction,
    saveWorktreePreferences,
    selectWorktree,
    startStream: start,
    starting,
    streams,
    worktreePreferences,
  }
}
