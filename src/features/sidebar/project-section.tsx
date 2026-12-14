import type { Tooltip } from '@base-ui/react/tooltip'
import { FolderGit2 } from 'lucide-react'
import type { SplitLayout } from '@/features/logs/log-types'
import type { Repository, WorktreeEntry, WorktreePreferences } from '@/features/projects/project-types'
import { OtherWorktrees } from './other-worktrees'
import { ProjectActions } from './project-actions'
import type { ActivityByRoot, Placement } from './sidebar-types'
import { WorktreeGroup } from './worktree-group'
import { WorktreeRow } from './worktree-row'
import { groupWorktrees, type WorktreeDetails } from './worktree-status'

interface ProjectSectionProps {
  repository: Repository
  preferences?: Partial<Record<string, WorktreePreferences>>
  activity: ActivityByRoot
  placement: Placement
  /** The project's last Git read failed, or the repository is unavailable. */
  unreadable: boolean
  now: number
  tooltip: Tooltip.Handle<WorktreeDetails>
  /** The worktree open in the active pane, when it belongs to this project. */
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

/** One project in the sidebar: its header and its worktrees, grouped into Pinned, Recently active and Other. */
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
    <section className='border-b border-border last:border-b-0'>
      <div className='flex items-center gap-2 pt-2 pr-2 pl-3 md:pl-4'>
        <FolderGit2
          className='size-4 shrink-0 text-muted-foreground'
          aria-hidden='true'
        />
        <h2
          className='flex-1 truncate text-sm font-semibold'
          title={commonDir}
        >{name}</h2>
        <ProjectActions
          name={name}
          busy={busy}
          onSettings={onSettings}
          onRefresh={onRefresh}
          onRemove={onRemove}
        />
      </div>
      {unavailable && (
        <p
          className='px-3 pb-2 text-xs text-muted-foreground'
          title={unavailable}
        >
          Repository unavailable
        </p>
      )}
      <div className='px-2 pb-2'>
        {pinned.length > 0 && (
          <WorktreeGroup
            label='Pinned'
            showLabel={showLabels}
            listLabel={name}
            entries={pinned}
            render={renderWorktree}
          />
        )}
        {recent.length > 0 && (
          <WorktreeGroup
            label='Recently active'
            showLabel={showLabels}
            listLabel={name}
            entries={recent}
            render={renderWorktree}
          />
        )}
        {other.length > 0 && (
          <OtherWorktrees
            repositoryId={commonDir}
            entries={other}
            foldable={showLabels}
            listLabel={name}
            selectedRoot={selectedRoot}
            isClean={(entry) => placement.clean.includes(entry.root)}
            render={renderWorktree}
          />
        )}
      </div>
    </section>
  )
}
