import { FolderGit2, Server } from 'lucide-react'

import type { ActivityByRoot, Placement } from './sidebar-types'
import type { SplitLayout } from '@/features/logs/log-types'
import type { Repository, WorktreeEntry, WorktreePreferences } from '@/features/projects/project-types'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, type TooltipHandle, TooltipTrigger } from '@/components/ui/tooltip'
import { projectLocationLabel } from '@/features/projects/remote-path'
import { cn } from '@/lib/utils'

import { OtherWorktrees } from './other-worktrees'
import { ProjectActions } from './project-actions'
import { remoteStatus } from './remote-status'
import { WorktreeGroup } from './worktree-group'
import { WorktreeRow } from './worktree-row'
import { groupWorktrees, type WorktreeDetails } from './worktree-status'

interface ProjectSectionProps {
  repository: Repository
  preferences?: Partial<Record<string, WorktreePreferences>>
  activity: ActivityByRoot
  placement: Placement
  unreadable: boolean
  now: number
  tooltip: TooltipHandle<WorktreeDetails>
  selectedRoot?: string
  busy: boolean
  onSelect: (root: string) => void
  onRename: (entry: WorktreeEntry) => void
  onPin: (root: string, pinned: boolean) => void
  onSplit: (root: string, layout: SplitLayout) => void
  onSettings: () => void
  onWorktreeSettings: (root: string) => void
  onRefresh: () => void
  onRemove: () => void
}

export function ProjectSection({
  repository,
  preferences,
  activity,
  placement,
  unreadable,
  now,
  tooltip,
  selectedRoot,
  busy,
  onSelect,
  onRename,
  onPin,
  onSplit,
  onSettings,
  onWorktreeSettings,
  onRefresh,
  onRemove
}: ProjectSectionProps) {
  const { commonDir, name, worktrees, unavailable } = repository
  const remote = remoteStatus(repository, unreadable)
  const projectLabel = projectLocationLabel(name, remote?.host ?? null)
  const ProjectIcon = remote ? Server : FolderGit2
  const { pinned, recent, other } = groupWorktrees(worktrees, preferences, placement)
  const groupCount = [pinned, recent, other].filter((entries) => entries.length > 0).length
  const showLabels = groupCount > 1

  const renderWorktree = (entry: WorktreeEntry) => (
    <WorktreeRow
      key={entry.root}
      entry={entry}
      preferences={preferences?.[entry.root]}
      activity={activity[entry.root]}
      unreadable={unreadable}
      now={now}
      tooltip={tooltip}
      selected={entry.root === selectedRoot}
      disabled={busy || !!unavailable}
      onSelect={() => onSelect(entry.root)}
      onRename={() => onRename(entry)}
      onPin={(pinned) => onPin(entry.root, pinned)}
      onSplit={(layout) => onSplit(entry.root, layout)}
      onSettings={() => onWorktreeSettings(entry.root)}
    />
  )

  return (
    <section className='pb-2'>
      <div className='flex min-h-10.5 items-center gap-2 pl-1 md:pl-2'>
        <ProjectIcon
          className='size-4 shrink-0 text-muted-foreground'
          aria-hidden='true'
        />
        <div className='flex min-w-0 flex-1 items-center'>
          <h2
            className='truncate text-sm font-semibold'
            title={commonDir}
            aria-label={remote ? projectLabel : undefined}
          >{name}</h2>
          {remote && (
            <Tooltip>
              <TooltipTrigger
                render={<span />}
                role='img'
                tabIndex={0}
                aria-label={remote.host + ', ' + remote.label}
                className='grid size-6 shrink-0 cursor-help place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring'
              >
                <span className={cn('size-2 rounded-full', remote.color)} />
              </TooltipTrigger>
              <TooltipContent
                side='right'
                sideOffset={6}
                className='grid max-w-60 gap-1 py-2'
              >
                <span className='font-semibold'>{remote.label}</span>
                <span className='font-mono wrap-anywhere'>{remote.host}</span>
                <span className='text-background/75'>{remote.description}</span>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
        <ProjectActions
          name={projectLabel}
          busy={busy}
          onSettings={onSettings}
          onRefresh={onRefresh}
          onRemove={onRemove}
        />
      </div>
      {unavailable && (remote
        ? (
          <div className='notice mx-1 mb-1 grid gap-1 px-2 py-1.5 text-xs'>
            <p
              className='max-h-24 overflow-auto whitespace-pre-line'
              role='status'
              tabIndex={0}
            >{unavailable}</p>
            <Button
              className='h-7 justify-self-start px-2 text-xs text-foreground'
              variant='ghost'
              disabled={busy}
              onClick={onRefresh}
            >Refresh worktrees</Button>
          </div>
        )
        : (
          <p
            className='px-1 text-xs text-muted-foreground'
            title={unavailable}
          >
            Repository unavailable
          </p>
        ))}
      {pinned.length > 0 && (
        <WorktreeGroup
          label='Pinned'
          showLabel={showLabels}
          listLabel={projectLabel}
          entries={pinned}
          render={renderWorktree}
        />
      )}
      {recent.length > 0 && (
        <WorktreeGroup
          label='Recently active'
          showLabel={showLabels}
          listLabel={projectLabel}
          entries={recent}
          render={renderWorktree}
        />
      )}
      {other.length > 0 && (
        <OtherWorktrees
          repositoryId={commonDir}
          entries={other}
          foldable={showLabels}
          listLabel={projectLabel}
          selectedRoot={selectedRoot}
          isClean={(entry) => placement.clean.has(entry.root)}
          render={renderWorktree}
        />
      )}
    </section>
  )
}
