import { invoke } from '@tauri-apps/api/core'

import type { LogPaneId, SplitLayout, ViewerAction } from '@/features/logs/log-types'
import type { PaneDropZone, PaneLayout } from '@/features/logs/pane-layout'
import type { LogReaders } from '@/features/logs/use-log-streams'
import type { LogSettings, SavedWorkspace, Selection, WorkspaceView, Worktree } from '@/lib/bindings'

import { firstPane, newLayoutId, removePane, replaceNode, splitPane, swapPanes } from '@/features/logs/pane-layout'
import { readLogSettings } from '@/features/settings/use-log-settings'
import { createStore } from '@/lib/store'

import { canOpen } from './project-types'

type View = Pick<WorkspaceView, 'layout' | 'activePane'>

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

export function restorableView({ view, repositories, selection }: SavedWorkspace): WorkspaceView {
  function available(pane?: Selection | null) {
    return pane && repositories.some((project) => project.commonDir === pane.commonDir
      && !project.unavailable
      && project.worktrees.some((entry) => entry.root === pane.root && canOpen(entry)))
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
      panes: Object.fromEntries(paneIds(next.layout).map((id) => [id, streams[id]?.worktree ?? null]))
    }

    // Only the writes need ordering. No UI action has to wait for the disk.
    const write = () => invoke<void>('save_workspace_view', { view: snapshot })
    lastWrite = lastWrite.then(write, write)
    return lastWrite
  }

  async function restore(saved: SavedWorkspace) {
    const { layout, activePane, panes } = restorableView(saved)
    const results = await Promise.allSettled(Object.entries(panes).map(([pane, selection]) =>
      selection ? readers.start(pane, selection.root, selection) : undefined
    ))

    view.set({
      layout,
      activePane
    })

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
