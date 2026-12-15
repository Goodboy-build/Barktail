import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { GripHorizontal, X } from 'lucide-react'

import type { LogPaneId, ViewerDefaults } from '@/features/logs/log-types'

import { Button } from '@/components/ui/button'
import { minimumPaneSize, type PaneLayout } from '@/features/logs/pane-layout'
import { SplitLogPanes } from '@/features/logs/split-log-panes'
import { usePaneDrag } from '@/features/logs/use-pane-drag'
import { WorktreeLogPanel } from '@/features/logs/worktree-log-panel'
import { canOpen, gitWorktreeLabel, type Repository, type WorktreeEntry } from '@/features/projects/project-types'
import { RenameWorktreeDialog } from '@/features/projects/rename-worktree-dialog'
import { useWorkspace } from '@/features/projects/use-workspace'
import { WorkspaceEmptyState } from '@/features/projects/workspace-empty-state'
import { WorkspaceLoadingScreen } from '@/features/projects/workspace-loading-screen'
import { LogDirectorySettings } from '@/features/settings/log-directory-settings'
import { TerminalDefaultsDialog } from '@/features/settings/terminal-defaults-dialog'
import { readLogSettings, type SettingsChanges, useLogSettings } from '@/features/settings/use-log-settings'
import { useSettingsShortcut } from '@/features/settings/use-settings-shortcut'
import { WorktreeSidebar } from '@/features/sidebar/worktree-sidebar'
import { cn } from '@/lib/utils'

const INITIAL_LOG_READ_TIMEOUT_MS = 5_000
const hasMacTitleBar = isTauri() && navigator.userAgent.includes('Macintosh')

const dropPreview = {
  top: 'inset-x-0 top-0 h-1/2',
  bottom: 'inset-x-0 bottom-0 h-1/2',
  left: 'inset-y-0 left-0 w-1/2',
  right: 'inset-y-0 right-0 w-1/2',
  center: 'inset-0',
}

const dropGuides = [
  {
    zone: 'top',
    label: 'Above',
    position: 'top-2 left-1/2 -translate-x-1/2'
  },
  {
    zone: 'left',
    label: 'Left',
    position: 'top-1/2 left-2 -translate-y-1/2'
  },
  {
    zone: 'center',
    label: 'Swap',
    position: 'top-1/2 left-1/2 -translate-1/2'
  },
  {
    zone: 'right',
    label: 'Right',
    position: 'top-1/2 right-2 -translate-y-1/2'
  },
  {
    zone: 'bottom',
    label: 'Below',
    position: 'bottom-2 left-1/2 -translate-x-1/2'
  },
] as const

export function App() {
  const settings = useLogSettings()
  const [viewerDefaults, setViewerDefaults] = useState<ViewerDefaults | null>(null)
  const [workspaceVisible, setWorkspaceVisible] = useState(false)
  const [sidebarLoaded, setSidebarLoaded] = useState(false)
  const [initialLogReadTimedOut, setInitialLogReadTimedOut] = useState(false)
  const [renameTarget, setRenameTarget] = useState<{ commonDir: string
    entry: WorktreeEntry } | null>(null)

  const dialogOpen = settings.dialog !== null || renameTarget !== null || viewerDefaults !== null
  const workspace = useWorkspace(!workspaceVisible || dialogOpen)
  const { activePane, activeStream, busy, layout, repositories, runAction, starting, streams } = workspace
  const paneDrag = usePaneDrag(busy, workspace.movePane)
  const split = layout.kind === 'split'
  const minimum = split ? minimumPaneSize(layout) : undefined
  const hasWorktrees = repositories.some((entry) => !entry.unavailable && entry.worktrees.some(canOpen))
  const initialLogsPending = Object.values(streams).some((stream) => stream?.status === null)
  const readyToReveal = !starting
    && (repositories.length === 0 || sidebarLoaded)
    && (!initialLogsPending || initialLogReadTimedOut)

  useEffect(() => {
    if (workspaceVisible || starting || !initialLogsPending) {
      return
    }

    // Let the workspace open if a reader stalls during its first scan.
    const timeout = window.setTimeout(() => setInitialLogReadTimedOut(true), INITIAL_LOG_READ_TIMEOUT_MS)
    return () => window.clearTimeout(timeout)
  }, [workspaceVisible, starting, initialLogsPending])

  useEffect(() => {
    if (workspaceVisible || !readyToReveal) {
      return
    }

    // Give the sidebar and log panes a paint before starting the fade.
    let revealFrame = 0
    const paintFrame = requestAnimationFrame(() => {
      revealFrame = requestAnimationFrame(() => setWorkspaceVisible(true))
    })

    return () => {
      cancelAnimationFrame(paintFrame)
      cancelAnimationFrame(revealFrame)
    }
  }, [workspaceVisible, readyToReveal])

  useSettingsShortcut(() => {
    if (workspaceVisible && !dialogOpen) {
      void runAction(async () => {
        setViewerDefaults(await invoke<ViewerDefaults>('get_viewer_defaults'))
      })
    }
  })

  function saveViewerDefaults(defaults: ViewerDefaults) {
    void runAction(async () => {
      await invoke('save_viewer_defaults', { defaults })
      setViewerDefaults(null)
    })
  }

  function openLogSettings(project: Repository, worktreeRoot: string | null = null) {
    void runAction(() => settings.open({
      commonDir: project.commonDir,
      name: project.name,
      worktreeRoot,
    }))
  }

  function saveLogSettings(changes: SettingsChanges) {
    void runAction(async () => {
      const result = await settings.save(changes)
      if (!result) {
        return
      }

      const { target, saved } = result
      const restarted = await Promise.allSettled(Object.entries(streams).map(async ([pane, stream]) => {
        const worktree = stream?.worktree
        if (worktree?.commonDir !== target.commonDir) {
          return
        }

        if (target.worktreeRoot && worktree.root !== target.worktreeRoot) {
          return
        }

        const current = worktree.root === target.worktreeRoot
          ? saved
          : await readLogSettings(target.commonDir, worktree.root)

        if (current.effectiveDirectory !== worktree.logDirectory) {
          await workspace.startStream(pane, worktree.root)
        }
      }))

      const failure = restarted.find((result) => result.status === 'rejected')
      if (failure) {
        throw new Error('Settings saved, but Barktail could not restart a log stream. ' + String(failure.reason), { cause: failure.reason })
      }
    })
  }

  function showRenameWorktree(commonDir: string, entry: WorktreeEntry) {
    workspace.clearError()
    setRenameTarget({
      commonDir,
      entry
    })
  }

  function renameWorktree(name: string | null) {
    if (!renameTarget) {
      return
    }

    const { commonDir, entry } = renameTarget
    void runAction(async () => {
      await workspace.saveWorktreePreferences(commonDir, entry.root, {
        kind: 'rename',
        name
      })

      setRenameTarget(null)
    })
  }

  function renderPane(pane: LogPaneId, atTop: boolean) {
    const stream = streams[pane]
    const worktree = stream?.worktree
    const repository = repositories.find((entry) => entry.commonDir === worktree?.commonDir)
    const entry = repository?.worktrees.find((entry) => entry.root === worktree?.root)
    const customName = worktree && workspace.worktreePreferences[worktree.commonDir]?.[worktree.root]?.name
    const label = entry && repository ? repository.name + ' · ' + (customName ?? gitWorktreeLabel(entry)) : worktree?.root
    const paneName = label ?? 'Empty log pane'
    const dropZone = paneDrag.target?.pane === pane ? paneDrag.target.zone : null

    let content
    if (stream && repository) {
      content = (
        <WorktreeLogPanel
          key={stream.worktree.logDirectory}
          worktree={stream.worktree}
          status={stream.status}
          lines={stream.lines}
          busy={busy}
          clearShortcutEnabled={workspaceVisible && pane === activePane && !dialogOpen}
          onChangeViewer={(change) => workspace.changePaneViewer(pane, change)}
          onClear={() => workspace.clearPane(pane)}
        />
      )
    } else if (split) {
      content = (
        <div className='viewer'>
          <p className='log-empty'>
            {hasWorktrees ? 'Choose a worktree from the sidebar.' : 'No worktrees available.'}
          </p>
        </div>
      )
    } else {
      content = (
        <WorkspaceEmptyState
          hasProjects={repositories.length > 0}
          hasWorktrees={hasWorktrees}
        />
      )
    }

    return (
      <section
        key={pane}
        aria-label={split ? paneName : undefined}
        data-log-pane={pane}
        data-active={pane === activePane}
        onClickCapture={(event) => {
          const target = event.target
          if (!split || !(target instanceof Element) || !event.currentTarget.contains(target)) {
            return
          }

          if (target.closest('[data-pane-header], button[aria-pressed]')) {
            return
          }

          workspace.activatePane(pane)
        }}
        className='relative flex min-h-0 min-w-0 flex-1 flex-col'
      >
        {dropZone && (
          <div
            aria-hidden='true'
            className='pointer-events-none absolute inset-0 z-30 rounded-lg bg-background/55'
          >
            <div className={cn('absolute rounded-lg border-2 border-primary bg-primary/15', dropPreview[dropZone])} />
            {dropGuides.map(({ zone, label, position }) => (
              <span
                key={zone}
                className={cn(
                  'absolute rounded-md border px-1.5 py-1 text-[11px] font-medium shadow-md',
                  position,
                  zone === dropZone ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground',
                )}
              >
                {label}
              </span>
            ))}
          </div>
        )}
        <div
          className={cn(
            'flex shrink-0 items-center justify-between gap-2 select-none',
            atTop ? 'h-titlebar pt-2' : 'h-9 pb-1'
          )}
          data-pane-header=''
          data-tauri-drag-region={atTop && hasMacTitleBar ? 'deep' : undefined}
        >
          {split
            ? (
              <>
                <Button
                  variant='ghost'
                  aria-label={'Select pane for ' + paneName}
                  aria-pressed={pane === activePane}
                  title='Drag to rearrange panes'
                  className='h-7 min-w-0 shrink cursor-grab touch-none justify-start gap-1 px-1 text-xs text-muted-foreground active:cursor-grabbing aria-pressed:font-semibold aria-pressed:text-primary'
                  disabled={busy}
                  onPointerDown={(event) => paneDrag.start(event, pane)}
                  onPointerMove={paneDrag.move}
                  onPointerUp={paneDrag.finish}
                  onPointerCancel={paneDrag.finish}
                  onLostPointerCapture={paneDrag.finish}
                  onClick={(event) => {
                    if (paneDrag.allowClick(event)) {
                      workspace.activatePane(pane)
                    }
                  }}
                >
                  <GripHorizontal aria-hidden='true' />
                  <span className='truncate'>{paneName}</span>
                </Button>
                <Button
                  variant='ghost'
                  size='icon'
                  className='size-7 text-muted-foreground'
                  aria-label={'Close pane for ' + paneName}
                  title='Close pane'
                  disabled={busy}
                  onClick={() => workspace.closePane(pane)}
                >
                  <X aria-hidden='true' />
                </Button>
              </>
            )
            : (
              <span className='truncate px-2 text-xs font-semibold'>{label}</span>
            )}
        </div>
        {content}
      </section>
    )
  }

  function renderLayout(node: PaneLayout, atTop = true) {
    if (node.kind === 'pane') {
      return renderPane(node.id, atTop)
    }

    return (
      <SplitLogPanes
        key={node.id}
        split={node}
        busy={busy}
        onResize={(percent) => workspace.resizeSplit(node.id, percent)}
      >
        {[renderLayout(node.first, atTop), renderLayout(node.second, atTop && node.direction !== 'stacked')]}
      </SplitLogPanes>
    )
  }

  return (
    <div className='fixed inset-0 flex flex-col bg-frame'>
      {hasMacTitleBar && (!workspaceVisible || repositories.length === 0) && (
        <div
          className='absolute inset-x-0 top-0 h-titlebar select-none'
          data-tauri-drag-region=''
          aria-hidden='true'
        />
      )}
      <main
        className='flex min-h-0 flex-1 flex-col'
        inert={!workspaceVisible}
      >
        {viewerDefaults && (
          <TerminalDefaultsDialog
            defaults={viewerDefaults}
            busy={busy}
            error={workspace.error}
            onClose={() => {
              setViewerDefaults(null)
              workspace.clearError()
            }}
            onSave={saveViewerDefaults}
          />
        )}
        {settings.dialog && (
          <LogDirectorySettings
            settings={settings.dialog.values}
            repositoryName={settings.dialog.target.name}
            worktreeRoot={settings.dialog.target.worktreeRoot ?? undefined}
            busy={busy}
            error={workspace.error}
            onClose={() => {
              settings.close()
              workspace.clearError()
            }}
            onSave={saveLogSettings}
          />
        )}
        {renameTarget && (
          <RenameWorktreeDialog
            entry={renameTarget.entry}
            name={workspace.worktreePreferences[renameTarget.commonDir]?.[renameTarget.entry.root]?.name ?? null}
            busy={busy}
            error={workspace.error}
            onClose={() => {
              setRenameTarget(null)
              workspace.clearError()
            }}
            onSave={renameWorktree}
          />
        )}
        {repositories.length > 0
          ? (
            <div className='flex min-h-0 flex-1'>
              <WorktreeSidebar
                hasMacTitleBar={hasMacTitleBar}
                repositories={repositories}
                worktreePreferences={workspace.worktreePreferences}
                activeRepositoryId={activeStream?.worktree?.commonDir ?? null}
                selectedRoot={activeStream?.worktree?.root}
                busy={busy}
                onActivityLoadedChange={setSidebarLoaded}
                onAdd={workspace.addRepository}
                onSelect={workspace.selectWorktree}
                onRename={showRenameWorktree}
                onPin={workspace.pinWorktree}
                onSplit={workspace.openSplit}
                onSettings={openLogSettings}
                onWorktreeSettings={openLogSettings}
                onRefresh={workspace.refreshWorktrees}
                onRemove={workspace.removeRepository}
              />
              <div className='min-h-0 min-w-0 flex-1 overflow-auto px-2 pb-2'>
                <div
                  className='flex h-full'
                  style={{
                    minWidth: minimum?.width,
                    minHeight: minimum?.height
                  }}
                >
                  {!starting && renderLayout(layout)}
                </div>
              </div>
            </div>
          )
          : !starting && (
            <WorkspaceEmptyState
              hasProjects={false}
              hasWorktrees={false}
              busy={busy}
              onAdd={workspace.addRepository}
            />
          )}
        {!dialogOpen && workspace.error && (
          <p
            className='notice mx-2 mb-2 max-h-[30dvh] shrink-0 overflow-auto whitespace-pre-line'
            role='alert'
          >{workspace.error}</p>
        )}
      </main>
      <WorkspaceLoadingScreen exiting={workspaceVisible} />
    </div>
  )
}
