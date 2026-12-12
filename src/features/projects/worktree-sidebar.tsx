import { ChevronRight, CircleDot, FolderGit2, GitBranch, GitFork, Pin } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import type { SplitLayout } from '@/features/logs/log-types'
import { AddRepositoryButton } from './add-repository-button'
import { ProjectActions } from './project-actions'
import {
  canOpen,
  gitWorktreeLabel,
  type Repository,
  type WorktreeEntry,
  type WorktreePreferences,
  type WorktreePreferencesByProject
} from './project-types'
import { WorktreeActions } from './worktree-actions'

interface WorktreeSidebarProps {
  repositories: Repository[]
  worktreePreferences: WorktreePreferencesByProject
  activeRepositoryId: string | null
  selectedRoot?: string
  busy: boolean
  updateNotice: ReactNode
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

function worktreeStatus(entry: WorktreeEntry) {
  if (entry.bare) {
    return 'Bare repository'
  }
  if (entry.missing) {
    return 'Missing'
  }
  if (entry.prunable) {
    return 'Unavailable'
  }
  if (entry.locked) {
    return 'Locked'
  }
}

interface WorktreeRowProps {
  entry: WorktreeEntry
  preferences?: WorktreePreferences
  selected: boolean
  disabled: boolean
  onSelect: () => void
  onRename: () => void
  onPin: (pinned: boolean) => void
  onSplit: (layout: SplitLayout) => void
  onSettings: () => void
}

function WorktreeRow({
  entry,
  preferences,
  selected,
  disabled,
  onSelect,
  onRename,
  onPin,
  onSplit,
  onSettings
}: WorktreeRowProps) {
  const pinned = preferences?.pinned ?? false
  const Icon = pinned ? Pin : entry.detached ? CircleDot : GitBranch
  const gitLabel = gitWorktreeLabel(entry)
  const label = preferences?.name ?? gitLabel
  const status = worktreeStatus(entry)

  return (
    <li
      className='group/worktree relative rounded-md hover:bg-accent data-selected:bg-accent'
      data-selected={selected ? '' : undefined}
    >
      <Button
        variant='ghost'
        className='h-auto min-h-12 w-full justify-start gap-2 px-2 py-2 text-left aria-[current=true]:text-primary'
        aria-current={selected ? 'true' : undefined}
        disabled={disabled || !canOpen(entry)}
        onClick={onSelect}
      >
        <Icon
          aria-hidden='true'
          className='self-start'
        />
        <span className='min-w-0 flex-1'>
          <span
            className='block truncate'
            dir='auto'
          >{label}</span>
          {pinned && <span className='sr-only'>Pinned</span>}
          {label !== gitLabel && (
            <span
              className='block truncate text-xs font-normal text-muted-foreground'
              dir='auto'
            >
              {gitLabel}
            </span>
          )}
          <span
            className='block truncate font-mono text-xs font-normal text-muted-foreground'
            dir='auto'
          >
            {entry.root}
          </span>
          {status && <span className='block text-xs font-normal text-muted-foreground'>{status}</span>}
        </span>
      </Button>
      <WorktreeActions
        label={label}
        pinned={pinned}
        disabled={disabled}
        onRename={onRename}
        onPin={() => onPin(!pinned)}
        onSplit={canOpen(entry) ? onSplit : undefined}
        onSettings={onSettings}
      />
    </li>
  )
}

export function WorktreeSidebar({
  repositories,
  worktreePreferences,
  activeRepositoryId,
  selectedRoot,
  busy,
  updateNotice,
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
  return (
    <aside className='flex w-44 shrink-0 flex-col overflow-hidden border-r border-border bg-card md:w-64'>
      <header className='flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4'>
        <GitFork
          className='size-5 shrink-0 text-primary'
          aria-hidden='true'
        />
        <h1 className='text-lg font-semibold'>Barktail</h1>
      </header>
      <nav
        className='min-h-0 flex-1 overflow-y-auto'
        aria-label='Projects and worktrees'
      >
        {repositories.map((repository) => {
          const { commonDir, name, worktrees, unavailable } = repository
          const preferences = worktreePreferences[commonDir]
          const pinned = worktrees.filter((entry) => preferences?.[entry.root]?.pinned)
          const unpinned = worktrees.filter((entry) => !preferences?.[entry.root]?.pinned)
          const renderWorktree = (entry: WorktreeEntry) => (
            <WorktreeRow
              key={entry.root}
              entry={entry}
              preferences={preferences?.[entry.root]}
              selected={commonDir === activeRepositoryId && entry.root === selectedRoot}
              disabled={busy || !!unavailable}
              onSelect={() => onSelect(commonDir, entry.root)}
              onRename={() => onRename(commonDir, entry)}
              onPin={(pinned) => onPin(commonDir, entry.root, pinned)}
              onSplit={(layout) => onSplit(entry.root, layout)}
              onSettings={() => onWorktreeSettings(repository, entry.root)}
            />
          )

          return (
            <section
              key={commonDir}
              className='border-b border-border last:border-b-0'
            >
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
                  onSettings={() => onSettings(repository)}
                  onRefresh={() => onRefresh(commonDir)}
                  onRemove={() => onRemove(commonDir)}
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
              <ul
                className='space-y-1 px-2 pb-2'
                aria-label={name}
              >
                {(pinned.length ? pinned : unpinned).map(renderWorktree)}
              </ul>
              {pinned.length > 0 && unpinned.length > 0 && (
                <details className='group/other px-2 pb-2'>
                  <summary
                    className='flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden'
                  >
                    <ChevronRight
                      className='size-4 shrink-0 group-open/other:rotate-90'
                      aria-hidden='true'
                    />
                    <span>Other worktrees ({unpinned.length})</span>
                  </summary>
                  <ul
                    className='mt-1 space-y-1'
                    aria-label='Other worktrees'
                  >
                    {unpinned.map(renderWorktree)}
                  </ul>
                </details>
              )}
            </section>
          )
        })}
      </nav>
      <div className='grid shrink-0 gap-2 border-t border-border p-2'>
        {updateNotice}
        <AddRepositoryButton
          className='w-full'
          busy={busy}
          onAdd={onAdd}
        />
      </div>
    </aside>
  )
}
