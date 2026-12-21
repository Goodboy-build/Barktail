import type { usePaneDrag } from './use-pane-drag'
import type { Workspace } from '@/features/projects/use-workspace'

import { gitWorktreeLabel } from '@/features/projects/project-types'
import { worktreePaneLabel } from '@/features/projects/remote-path'
import { WorkspaceEmptyState } from '@/features/projects/workspace-empty-state'
import { cn } from '@/lib/utils'

import { CloudLogPane } from './cloud-log-pane'
import { PaneHeader } from './pane-header'
import { WorktreeLogPanel } from './worktree-log-panel'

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

interface LogPaneProps {
  workspace: Workspace
  pane: string
  atTop: boolean
  hasWorktrees: boolean
  hasMacTitleBar: boolean
  clearShortcutEnabled: boolean
  paneDrag: ReturnType<typeof usePaneDrag>
}

export function LogPane({ workspace, pane, atTop, hasWorktrees, hasMacTitleBar, clearShortcutEnabled, paneDrag }: LogPaneProps) {
  const { activePane, cloud, cloudPanes, layout, repositories, starting, streams } = workspace
  const split = layout.kind === 'split'
  const cloudSource = cloudPanes?.[pane]
  const cloudProject = cloud.projects.find(({ projectId }) => projectId === cloudSource?.projectId)
  const stream = streams[pane]
  const worktree = stream?.worktree
  const repository = repositories.find((entry) => entry.commonDir === worktree?.commonDir)
  const entry = repository?.worktrees.find((entry) => entry.root === worktree?.root)
  const customName = worktree && workspace.worktreePreferences[worktree.commonDir]?.[worktree.root]?.name
  const label = entry && repository
    ? repository.name + ' · ' + (customName ?? gitWorktreeLabel(entry))
    : undefined

  let paneName = worktree ? worktreePaneLabel(worktree.root, label, repository?.sshUser) : 'Empty log pane'
  if (cloudSource && cloudProject) {
    paneName = [cloudSource.projectId, cloudSource.viewName].filter(Boolean).join(' · ')
  }

  const dropZone = paneDrag.target?.pane === pane ? paneDrag.target.zone : null

  let content
  if (cloudSource && cloudProject) {
    content = (
      <CloudLogPane
        workspace={workspace}
        pane={pane}
        source={cloudSource}
        project={cloudProject}
        clearShortcutEnabled={clearShortcutEnabled && pane === activePane}
      />
    )
  } else if (stream && repository) {
    content = (
      <WorktreeLogPanel
        key={JSON.stringify([stream.worktree.root, stream.worktree.logDirectory])}
        stream={stream}
        busy={starting}
        clearShortcutEnabled={clearShortcutEnabled && pane === activePane}
        summaryFields={{
          paths: workspace.summaryFields?.[pane],
          onChange: (path, enabled) => workspace.setSummaryField(pane, path, enabled)
        }}
        onChangeViewer={(change) => workspace.changePaneViewer(pane, change)}
        onClear={() => workspace.clearPane(pane)}
      />
    )
  } else if (!hasWorktrees && repositories.some((project) => project.restoring)) {
    content = (
      <div className='viewer'>
        <p
          className='log-empty'
          role='status'
        >Connecting to saved SSH projects…</p>
      </div>
    )
  } else if (cloud.projects.length || split) {
    const emptyWorktree = hasWorktrees ? 'Choose a worktree from the sidebar.' : 'No worktrees available.'
    const empty = cloud.projects.length ? 'Choose a log source from the sidebar.' : emptyWorktree

    content = (
      <div className='viewer'>
        <p className='log-empty'>{empty}</p>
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

        // A click on a dimmed row selects the pane. Its buttons and links still work immediately.
        if (pane !== activePane && target.closest('.log-row') && !target.closest('button, a')) {
          event.stopPropagation()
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
      <PaneHeader
        pane={pane}
        paneName={paneName}
        atTop={atTop}
        hasMacTitleBar={hasMacTitleBar}
        split={split}
        active={pane === activePane}
        busy={starting}
        paneDrag={paneDrag}
        onSelect={() => workspace.activatePane(pane)}
        onClose={() => workspace.closePane(pane)}
      />
      {content}
    </section>
  )
}
