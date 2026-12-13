import { useState } from 'react'
import { GripHorizontal, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { LogPaneId } from '@/features/logs/log-types'
import { minimumPaneSize, type PaneLayout } from '@/features/logs/pane-layout'
import { SplitLogPanes } from '@/features/logs/split-log-panes'
import { usePaneDrag } from '@/features/logs/use-pane-drag'
import { WorktreeLogPanel } from '@/features/logs/worktree-log-panel'
import { canOpen, gitWorktreeLabel, type Repository, type WorktreeEntry } from '@/features/projects/project-types'
import { RenameWorktreeDialog } from '@/features/projects/rename-worktree-dialog'
import { useWorkspace } from '@/features/projects/use-workspace'
import { WorkspaceEmptyState } from '@/features/projects/workspace-empty-state'
import { WorktreeSidebar } from '@/features/projects/worktree-sidebar'
import { LogDirectorySettings } from '@/features/settings/log-directory-settings'
import { readLogSettings, useLogSettings, type SettingsChanges } from '@/features/settings/use-log-settings'
import { ReleaseUpdateNotice } from '@/features/updates/release-update-notice'
import { useReleaseUpdate } from '@/features/updates/use-release-update'
import { cn } from '@/lib/utils'

const dropPreview = {
  top: 'inset-x-0 top-0 h-1/2',
  bottom: 'inset-x-0 bottom-0 h-1/2',
  left: 'inset-y-0 left-0 w-1/2',
  right: 'inset-y-0 right-0 w-1/2',
  center: 'inset-0',
}

const dropGuides = [
  { zone: 'top', label: 'Above', position: 'top-2 left-1/2 -translate-x-1/2' },
  { zone: 'left', label: 'Left', position: 'top-1/2 left-2 -translate-y-1/2' },
  { zone: 'center', label: 'Swap', position: 'top-1/2 left-1/2 -translate-1/2' },
  { zone: 'right', label: 'Right', position: 'top-1/2 right-2 -translate-y-1/2' },
  { zone: 'bottom', label: 'Below', position: 'bottom-2 left-1/2 -translate-x-1/2' },
] as const

export function App() {
  const settings = useLogSettings()
  const { update, dismissUpdate } = useReleaseUpdate()
  const [renameTarget, setRenameTarget] = useState<{ commonDir: string, entry: WorktreeEntry } | null>(null)
  const workspace = useWorkspace(settings.dialog !== null || renameTarget !== null)
  const { activePane, activeStream, busy, layout, repositories, runAction, streams } = workspace
  const paneDrag = usePaneDrag(busy, workspace.movePane)
  const split = layout.kind === 'split'
  const minimum = split ? minimumPaneSize(layout) : undefined
  const hasWorktrees = repositories.some((entry) => !entry.unavailable && entry.worktrees.some(canOpen))
  const updateNotice = update && <ReleaseUpdateNotice
    update={update}
    onDismiss={dismissUpdate}
  />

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
    setRenameTarget({ commonDir, entry })
  }

  function renameWorktree(name: string | null) {
    if (!renameTarget) {
      return
    }
    const { commonDir, entry } = renameTarget
    void runAction(async () => {
      await workspace.saveWorktreePreferences(commonDir, entry.root, { kind: 'rename', name })
      setRenameTarget(null)
    })
  }

  function renderPane(pane: LogPaneId) {
    const stream = streams[pane]
    const worktree = stream?.worktree
    const repository = repositories.find((entry) => entry.commonDir === worktree?.commonDir)
    const entry = repository?.worktrees.find((entry) => entry.root === worktree?.root)
    const customName = worktree && workspace.worktreePreferences[worktree.commonDir]?.[worktree.root]?.name
    const label = entry && repository ? repository.name + ' · ' + (customName ?? gitWorktreeLabel(entry)) : worktree?.root
    const paneName = label ?? 'Empty log pane'
    const dropZone = paneDrag.target?.pane === pane ? paneDrag.target.zone : null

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
        className={cn(
          'relative flex min-h-0 min-w-0 flex-1 flex-col',
          split && 'rounded-lg border border-border p-2 data-[active=true]:border-primary/45',
        )}
      >
        {dropZone && (
          <div
            aria-hidden='true'
            className='pointer-events-none absolute inset-0 z-10 rounded-lg bg-background/55'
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
        {split && (
          <div
            className='mb-1 flex items-center gap-1'
            data-pane-header=''
          >
            <Button
              variant='ghost'
              aria-label={'Select pane for ' + paneName}
              aria-pressed={pane === activePane}
              title='Drag to rearrange panes'
              className='h-7 min-w-0 flex-1 cursor-grab touch-none justify-start gap-1 px-1 text-xs text-muted-foreground select-none active:cursor-grabbing aria-pressed:bg-accent aria-pressed:text-primary'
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
          </div>
        )}
        {stream && repository ? (
          <WorktreeLogPanel
            key={stream.worktree.logDirectory}
            worktree={stream.worktree}
            status={stream.status}
            lines={stream.lines}
            busy={busy}
            compact={split}
            onChangeViewer={(change) => workspace.changePaneViewer(pane, change)}
            onClear={() => workspace.clearPane(pane)}
          />
        ) : split ? (
          <p className='grid flex-1 place-content-center p-2 text-center text-sm text-muted-foreground'>
            {hasWorktrees ? 'Choose a worktree from the sidebar.' : 'No worktrees available.'}
          </p>
        ) : (
          <WorkspaceEmptyState
            starting={workspace.starting}
            hasProjects={repositories.length > 0}
            hasWorktrees={hasWorktrees}
          />
        )}
      </section>
    )
  }

  function renderLayout(node: PaneLayout) {
    if (node.kind === 'pane') {
      return renderPane(node.id)
    }
    return (
      <SplitLogPanes
        key={node.id}
        split={node}
        busy={busy}
        onResize={(percent) => workspace.resizeSplit(node.id, percent)}
      >
        {[renderLayout(node.first), renderLayout(node.second)]}
      </SplitLogPanes>
    )
  }

  return (
    <main className='flex h-dvh flex-col'>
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
      {!settings.dialog && !renameTarget && workspace.error && (
        <p
          className='notice mx-4 mt-2 whitespace-pre-line'
          role='alert'
        >{workspace.error}</p>
      )}

      {repositories.length > 0 ? (
        <div className='flex min-h-0 flex-1'>
          <WorktreeSidebar
            repositories={repositories}
            worktreePreferences={workspace.worktreePreferences}
            activeRepositoryId={activeStream?.worktree?.commonDir ?? null}
            selectedRoot={activeStream?.worktree?.root}
            busy={busy}
            updateNotice={updateNotice}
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
          <div className='min-h-0 min-w-0 flex-1 overflow-auto p-3 md:p-4'>
            <div
              className='flex h-full'
              style={{ minWidth: minimum?.width, minHeight: minimum?.height }}
            >
              {renderLayout(layout)}
            </div>
          </div>
        </div>
      ) : (
        <>
          <WorkspaceEmptyState
            starting={workspace.starting}
            hasProjects={false}
            hasWorktrees={false}
            busy={busy}
            onAdd={workspace.addRepository}
          />
          {updateNotice && <div className='mx-auto w-64 p-2'>{updateNotice}</div>}
        </>
      )}
    </main>
  )
}
