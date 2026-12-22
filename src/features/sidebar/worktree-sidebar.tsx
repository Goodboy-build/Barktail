import { useEffect, useState } from 'react'
import { ScrollArea } from '@base-ui/react/scroll-area'

import type { WorktreeDetails } from './worktree-status'
import type { SplitLayout } from '@/features/logs/log-types'
import type { Repository, WorktreeEntry, WorktreePreferencesByProject } from '@/features/projects/project-types'

import { BarktailMark } from '@/components/barktail-mark'
import { createTooltipHandle } from '@/components/ui/tooltip'
import { AddRepositorySplitButton } from '@/features/projects/add-repository-button'

import { CloudProjectsSection, type CloudProjectsSectionProps } from './cloud-projects-section'
import { ProjectSection } from './project-section'
import { SidebarSkeleton } from './sidebar-skeleton'
import { useHeldPlacement } from './use-held-placement'
import { useWorktreeActivity } from './use-worktree-activity'
import { WorktreeTooltip } from './worktree-tooltip'

interface WorktreeSidebarProps {
  hasMacTitleBar: boolean
  repositories: Repository[]
  worktreePreferences: WorktreePreferencesByProject
  activeRepositoryId: string | null
  selectedRoot?: string
  busy: boolean
  cloud: Omit<CloudProjectsSectionProps, 'busy'>
  onActivityLoadedChange: (loaded: boolean) => void
  onAdd: () => void
  onAddRemote: () => void
  onAddCloud: () => void
  onSelect: (repositoryId: string, root: string) => void
  onRename: (repositoryId: string, entry: WorktreeEntry) => void
  onPin: (repositoryId: string, root: string, pinned: boolean) => void
  onSplit: (root: string, layout: SplitLayout) => void
  onSettings: (repository: Repository) => void
  onWorktreeSettings: (repository: Repository, root: string) => void
  onRefresh: (repositoryId: string) => void
  onRemoteActivityFailed: (repository: Repository, message: string) => void
  onRemove: (repositoryId: string) => void
}

export function WorktreeSidebar({
  hasMacTitleBar,
  repositories,
  worktreePreferences,
  activeRepositoryId,
  selectedRoot,
  busy,
  cloud,
  onActivityLoadedChange,
  onAdd,
  onAddRemote,
  onAddCloud,
  onSelect,
  onRename,
  onPin,
  onSplit,
  onSettings,
  onWorktreeSettings,
  onRefresh,
  onRemoteActivityFailed,
  onRemove
}: WorktreeSidebarProps) {
  const { loaded, activity, failed, checkedAt } = useWorktreeActivity(repositories, onRemoteActivityFailed)
  const { placement, holdHandlers } = useHeldPlacement(activity, checkedAt)
  const [rowTooltip] = useState(() => createTooltipHandle<WorktreeDetails>())

  useEffect(() => onActivityLoadedChange(loaded), [loaded, onActivityLoadedChange])

  return (
    <aside className='flex w-46 shrink-0 flex-col overflow-hidden md:w-64'>
      <header
        className='flex h-titlebar shrink-0 items-center gap-1.5 pl-4 select-none data-tauri-drag-region:pl-22 md:gap-2 md:data-tauri-drag-region:pl-23'
        data-tauri-drag-region={hasMacTitleBar ? 'deep' : undefined}
      >
        <BarktailMark className='size-6.5 shrink-0' />
        <h1 className='font-semibold md:text-lg'>Barktail</h1>
      </header>
      {loaded
        ? (
          <>
            <ScrollArea.Root
              className='min-h-0 flex-1'
              {...holdHandlers}
            >
              <ScrollArea.Viewport
                render={<nav />}
                aria-label='Projects and worktrees'
                className='h-full'
                style={{ overflowX: 'hidden' }}
              >
                <ScrollArea.Content
                  className='divide-y divide-border px-2'
                  style={{ minWidth: 0 }}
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
                        unreadable={!!repository.unavailable || !!repository.activityError || failed.includes(commonDir)}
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
                  <CloudProjectsSection
                    {...cloud}
                    busy={busy}
                  />
                </ScrollArea.Content>
              </ScrollArea.Viewport>
              <ScrollArea.Scrollbar className='w-2 px-px py-0.5 opacity-0 motion-safe:transition-opacity data-hovering:opacity-100'>
                <ScrollArea.Thumb className='rounded-full bg-input' />
              </ScrollArea.Scrollbar>
            </ScrollArea.Root>
            <WorktreeTooltip handle={rowTooltip} />
          </>
        )
        : <SidebarSkeleton />}
      <div className='mx-2 shrink-0 border-t border-border py-2'>
        <AddRepositorySplitButton
          busy={busy}
          onAdd={onAdd}
          onAddRemote={onAddRemote}
          onAddCloud={onAddCloud}
        />
      </div>
    </aside>
  )
}
