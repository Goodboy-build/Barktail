import { useEffect, useState } from 'react'

import type { WorktreeDetails } from './worktree-status'
import type { SplitLayout } from '@/features/logs/log-types'
import type { Repository, WorktreeEntry, WorktreePreferencesByProject } from '@/features/projects/project-types'

import { createTooltipHandle } from '@/components/ui/tooltip'
import { AddRepositoryButton } from '@/features/projects/add-repository-button'
import { cn } from '@/lib/utils'

import { ProjectSection } from './project-section'
import { SidebarSkeleton } from './sidebar-skeleton'
import { useHeldPlacement } from './use-held-placement'
import { useWindowControls } from './use-window-controls'
import { useWorktreeActivity } from './use-worktree-activity'
import { WorktreeTooltip } from './worktree-tooltip'

const barktailMarkUrl = new URL('./barktail-mark.svg?no-inline', import.meta.url).href

interface WorktreeSidebarProps {
  repositories: Repository[]
  worktreePreferences: WorktreePreferencesByProject
  activeRepositoryId: string | null
  selectedRoot?: string
  busy: boolean
  onActivityLoadedChange: (loaded: boolean) => void
  onAdd: () => void
  onSelect: (repositoryId: string, root: string) => void
  onRename: (repositoryId: string, entry: WorktreeEntry) => void
  onPin: (repositoryId: string, root: string, pinned: boolean) => void
  onSplit: (root: string, layout: SplitLayout) => void
  onSettings: (repository: Repository) => void
  onWorktreeSettings: (repository: Repository, root: string) => void
  onRefresh: (repositoryId: string) => void
  onRemove: (repositoryId: string) => void
}

export function WorktreeSidebar({
  repositories,
  worktreePreferences,
  activeRepositoryId,
  selectedRoot,
  busy,
  onActivityLoadedChange,
  onAdd,
  onSelect,
  onRename,
  onPin,
  onSplit,
  onSettings,
  onWorktreeSettings,
  onRefresh,
  onRemove
}: WorktreeSidebarProps) {
  const { loaded, activity, failed, checkedAt } = useWorktreeActivity(repositories)
  const { placement, holdHandlers } = useHeldPlacement(activity, checkedAt)
  const [rowTooltip] = useState(() => createTooltipHandle<WorktreeDetails>())
  const windowControls = useWindowControls()

  useEffect(() => onActivityLoadedChange(loaded), [loaded, onActivityLoadedChange])

  return (
    <aside className='frame-surface flex w-44 shrink-0 flex-col overflow-hidden bg-card md:w-64'>
      {/* The header ends where the log toolbar does: the 8px frame gap plus the 42px toolbar. */}
      <header
        data-tauri-drag-region='deep'
        className={cn(
          'flex h-12.5 shrink-0 items-center gap-3 border-b border-border',
          windowControls ? 'ps-24 pe-3 md:pe-4' : 'px-3 md:px-4',
        )}
      >
        <span className='flex w-4 shrink-0 justify-center'>
          <img
            className='w-6.5 max-w-none shrink-0'
            src={barktailMarkUrl}
            alt=''
          />
        </span>
        <h1 className={cn('text-lg font-semibold', windowControls && 'max-md:sr-only')}>Barktail</h1>
      </header>
      {loaded
        ? (
          <>
            <nav
              className='min-h-0 flex-1 overflow-y-auto'
              aria-label='Projects and worktrees'
              {...holdHandlers}
            >
              {repositories.map((repository) => {
                const { commonDir } = repository
                return (
                  <ProjectSection
                    key={commonDir}
                    repository={repository}
                    preferences={worktreePreferences[commonDir]}
                    activity={activity}
                    placement={placement}
                    unreadable={!!repository.unavailable || failed.includes(commonDir)}
                    now={checkedAt}
                    tooltip={rowTooltip}
                    selectedRoot={commonDir === activeRepositoryId ? selectedRoot : undefined}
                    busy={busy}
                    onSelect={(root) => onSelect(commonDir, root)}
                    onRename={(entry) => onRename(commonDir, entry)}
                    onPin={(root, pinned) => onPin(commonDir, root, pinned)}
                    onSplit={onSplit}
                    onSettings={() => onSettings(repository)}
                    onWorktreeSettings={(root) => onWorktreeSettings(repository, root)}
                    onRefresh={() => onRefresh(commonDir)}
                    onRemove={() => onRemove(commonDir)}
                  />
                )
              })}
            </nav>
            <WorktreeTooltip handle={rowTooltip} />
          </>
        )
        : <SidebarSkeleton />}
      <div className='shrink-0 border-t border-border p-2'>
        <AddRepositoryButton
          className='w-full'
          busy={busy}
          onAdd={onAdd}
        />
      </div>
    </aside>
  )
}
