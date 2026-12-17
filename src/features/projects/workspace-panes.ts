import { invoke } from '@tauri-apps/api/core'

import type { Repository } from './project-types'
import type { LogPaneId, SplitLayout, ViewerAction } from '@/features/logs/log-types'
import type { PaneDropZone, PaneLayout } from '@/features/logs/pane-layout'
import type { LogReaders } from '@/features/logs/use-log-streams'
import type { LogSettings, SavedWorkspace, Selection, WorkspaceView, Worktree } from '@/lib/bindings'

import { firstPane, newLayoutId, removePane, replaceNode, splitPane, swapPanes } from '@/features/logs/pane-layout'
import { readLogSettings } from '@/features/settings/use-log-settings'
import { createStore } from '@/lib/store'

import { canOpen } from './project-types'

type View = Pick<WorkspaceView, 'layout' | 'activePane'>
type InitialWorkspace = Omit<SavedWorkspace, 'repositories'> & { repositories: Repository[] }

const initialView: View = {
  layout: {
    kind: 'pane',
    id: 'first'
  },
  activePane: 'first',
}

function paneIds(layout: PaneLayout): string[] {
  return layout.kind === 'pane' ? [layout.id] : [...paneIds(layout.first), ...paneIds(layout.second)]
}

function hasRoot(project: Repository, root: string) {
  return project.worktrees.some((entry) => entry.root === root && canOpen(entry))
}

export function restorableView({ view, repositories, selection }: InitialWorkspace): WorkspaceView {
  function available(pane?: Selection | null) {
    return pane && repositories.some((project) => project.commonDir === pane.commonDir
      && !project.unavailable
      && (project.restoring || hasRoot(project, pane.root)))
      ? pane
      : null
  }

  if (view) {
    return {
      ...view,
      panes: Object.fromEntries(paneIds(view.layout).map((id) => [id, available(view.panes[id])]))
    }
  }

  const project = repositories.find((entry) => !entry.unavailable && entry.initialRoot)
  const fallback = project?.initialRoot
    ? {
      commonDir: project.commonDir,
      root: project.initialRoot
    }
    : null

  return {
    ...initialView,
    panes: { first: available(selection) ?? fallback }
  }
}

export function createWorkspacePanes(readers: LogReaders) {
  const view = createStore(initialView)
  // Keep the saved pane and its viewer settings until the host answers, even
  // if a layout change or an edit in another pane saves the workspace first.
  const deferred = new Map<LogPaneId, Selection | null>()
  let lastWrite = Promise.resolve()

  // Snapshot live selections at save time. This includes every successfully
  // restarted reader, even if a different pane failed to switch directory.
  function save(next = view.getSnapshot()) {
    if (next !== view.getSnapshot()) {
      view.set(next)
    }

    const streams = readers.getSnapshot()
    const snapshot: WorkspaceView = {
      ...next,
      panes: Object.fromEntries(paneIds(next.layout).map((id) => [id, streams[id]?.worktree ?? deferred.get(id) ?? null]))
    }

    // Only the writes need ordering. No UI action has to wait for the disk.
    const write = () => invoke<void>('save_workspace_view', { view: snapshot })
    lastWrite = lastWrite.then(write, write)
    return lastWrite
  }

  async function restore(saved: InitialWorkspace) {
    const { layout, activePane, panes } = restorableView(saved)
    const pending = new Set(saved.repositories.filter((project) => project.restoring).map((project) => project.commonDir))
    // Older workspaces without a saved layout open the first available checkout.
    // Reserve that fallback only when no local project could supply one.
    if (!saved.view && !panes.first && pending.size) {
      deferred.set('first', null)
    }

    const results = await Promise.allSettled(Object.entries(panes).map(([pane, selection]) => {
      if (!selection) {
        return
      }

      if (pending.has(selection.commonDir)) {
        deferred.set(pane, selection)
        return
      }

      return readers.start(pane, selection.root, selection)
    }))

    view.set({
      layout,
      activePane
    })

    const failure = results.find((result) => result.status === 'rejected')
    if (failure) {
      throw failure.reason
    }
  }

  function forgetRemote(commonDir: string) {
    for (const [pane, selection] of deferred) {
      if (selection?.commonDir === commonDir) {
        deferred.delete(pane)
      }
    }
  }

  async function restoreRemote(project: Repository, reconnect = false) {
    const starts: Promise<void>[] = []
    if (reconnect) {
      // An existing reader that cannot restart must not block other saved panes.
      starts.push(readers.reconcile(async (worktree, status) => {
        if (worktree.commonDir === project.commonDir && status?.kind === 'unavailable' && hasRoot(project, worktree.root)) {
          return 'restart'
        }
      }))
    }

    if (deferred.get('first') === null) {
      const first = project.worktrees.find(canOpen)
      if (first) {
        deferred.set('first', {
          commonDir: project.commonDir,
          root: first.root
        })
      }
    }

    for (const [pane, selection] of deferred) {
      if (selection?.commonDir !== project.commonDir || readers.isPending(pane)) {
        continue
      }

      if (!hasRoot(project, selection.root)) {
        deferred.delete(pane)
        continue
      }

      starts.push(readers.start(pane, selection.root, selection).then(() => {
        deferred.delete(pane)
      }))
    }

    const results = await Promise.allSettled(starts)
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) {
      throw failure.reason
    }
  }

  async function refreshDirectories(commonDir: string, root: string | null, saved: LogSettings) {
    try {
      await readers.reconcile(async (worktree) => {
        if (worktree.commonDir !== commonDir || (root && root !== worktree.root)) {
          return
        }

        const settings = root ? saved : await readLogSettings(commonDir, worktree.root)
        return settings.effectiveDirectory !== worktree.logDirectory ? 'restart' : undefined
      })
    } catch (error) {
      throw new Error('Settings saved, but Barktail could not restart a log stream. ' + String(error), { cause: error })
    } finally {
      await save()
    }
  }

  async function stopMatching(matches: (worktree: Worktree) => boolean) {
    let changed = false
    try {
      await readers.reconcile(async (worktree) => {
        if (matches(worktree)) {
          changed = true
          return 'stop'
        }
      })
    } finally {
      if (changed) {
        await save()
      }
    }
  }

  async function select(pane: LogPaneId, root: string | null) {
    deferred.delete(pane)
    if (root) {
      await readers.start(pane, root)
    } else {
      await readers.stop(pane)
    }

    await save()
  }

  function setActivePane(pane: LogPaneId) {
    const current = view.getSnapshot()
    if (current.activePane === pane || !paneIds(current.layout).includes(pane)) {
      return false
    }

    view.set({
      ...current,
      activePane: pane
    })

    return true
  }

  async function activate(pane: LogPaneId) {
    if (setActivePane(pane)) {
      await save()
    }
  }

  async function split(root: string, direction: SplitLayout) {
    const target = view.getSnapshot().activePane
    const pane = newLayoutId()
    await readers.start(pane, root)
    const { layout } = view.getSnapshot()
    if (!paneIds(layout).includes(target)) {
      await readers.stop(pane)
      return
    }

    await save({
      layout: replaceNode(layout, target, (node) => splitPane(node, pane, direction)),
      activePane: pane
    })
  }

  async function close(pane: LogPaneId) {
    const { layout, activePane } = view.getSnapshot()
    const remaining = removePane(layout, pane)
    if (!remaining) {
      return
    }

    deferred.delete(pane)
    await Promise.all([
      readers.stop(pane),
      save({
        layout: remaining,
        activePane: pane === activePane ? firstPane(remaining) : activePane
      })
    ])
  }

  async function move(source: LogPaneId, target: LogPaneId, zone: PaneDropZone) {
    const current = view.getSnapshot()
    const ids = paneIds(current.layout)
    if (source === target || !ids.includes(source) || !ids.includes(target)) {
      return
    }

    if (zone === 'center') {
      await save({
        ...current,
        layout: swapPanes(current.layout, source, target)
      })

      return
    }

    const remaining = removePane(current.layout, source)
    if (remaining) {
      const direction = zone === 'top' || zone === 'bottom' ? 'stacked' : 'side-by-side'
      const before = zone === 'top' || zone === 'left'
      await save({
        ...current,
        layout: replaceNode(remaining, target, (node) => splitPane(node, source, direction, before))
      })
    }
  }

  function resize(id: string, percent: number) {
    const current = view.getSnapshot()
    return save({
      ...current,
      layout: replaceNode(current.layout, id, (node) => node.kind === 'split'
        ? {
          ...node,
          percent
        }
        : node),
    })
  }

  async function changeViewer(pane: LogPaneId, action: ViewerAction) {
    // Activate immediately, then persist both changes in one snapshot.
    setActivePane(pane)
    try {
      await readers.updateViewer(pane, action)
    } finally {
      await save()
    }
  }

  return {
    getSnapshot: view.getSnapshot,
    subscribe: view.subscribe,
    restore,
    restoreRemote,
    forgetRemote,
    stopMatching,
    refreshDirectories,
    select,
    activate,
    split,
    close,
    move,
    resize,
    changeViewer
  }
}
