import { CircleDot, FolderGit2, GitBranch } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ProjectActions } from './project-actions'
import { canOpen, type Repository, type WorktreeEntry } from './project-types'

type SidebarProps = {
  repositories: Repository[]
  activeRepositoryId: string | null
  selectedRoot?: string
  busy: boolean
  onSelect: (repositoryId: string, root: string) => void
  onSettings: (repository: Repository) => void
  onRefresh: (repositoryId: string) => void
  onRemove: (repositoryId: string) => void
}

function worktreeStatus(entry: WorktreeEntry) {
  if (entry.bare) return 'Bare repository'
  if (entry.missing) return 'Missing'
  if (entry.prunable) return 'Unavailable'
  if (entry.locked) return 'Locked'
}

function WorktreeRow({ entry, selected, disabled, onSelect }: {
  entry: WorktreeEntry
  selected: boolean
  disabled: boolean
  onSelect: () => void
}) {
  const Icon = entry.detached ? CircleDot : GitBranch
  const label = entry.detached ? 'Detached HEAD' : entry.branch ?? 'Worktree'
  const status = worktreeStatus(entry)

  return (
    <li>
      <Button
        variant='ghost'
        className='h-auto min-h-12 w-full justify-start gap-2 px-2 py-2 text-left aria-[current=true]:bg-accent aria-[current=true]:text-primary'
        aria-current={selected ? 'true' : undefined}
        title={entry.root}
        disabled={disabled || !canOpen(entry)}
        onClick={onSelect}
      >
        <Icon aria-hidden='true' className='self-start' />
        <span className='min-w-0 flex-1'>
          <span className='block truncate'>{label}</span>
          <span className='block truncate font-mono text-xs font-normal text-muted-foreground' dir='auto'>
            {entry.root}
          </span>
          {status && <span className='block text-xs font-normal text-muted-foreground'>{status}</span>}
        </span>
      </Button>
    </li>
  )
}

export function WorktreeSidebar({ repositories, activeRepositoryId, selectedRoot, busy, onSelect, onSettings, onRefresh, onRemove }: SidebarProps) {
  return (
    <aside className='flex w-44 shrink-0 flex-col overflow-hidden border-r border-border bg-card md:w-64'>
      <nav className='min-h-0 overflow-y-auto' aria-label='Projects and worktrees'>
        {repositories.map((repository) => {
          const { commonDir, name, worktrees, unavailable } = repository

          return (
            <section key={commonDir} className='border-b border-border last:border-b-0'>
              <div className='flex items-center gap-2 px-3 pt-2 md:px-4'>
                <FolderGit2 className='size-4 shrink-0 text-muted-foreground' aria-hidden='true' />
                <h2 className='flex-1 truncate text-sm font-semibold' title={commonDir}>{name}</h2>
                <ProjectActions
                  name={name}
                  busy={busy}
                  onSettings={() => onSettings(repository)}
                  onRefresh={() => onRefresh(commonDir)}
                  onRemove={() => onRemove(commonDir)}
                />
              </div>
              {unavailable && (
                <p className='px-3 pb-2 text-xs text-muted-foreground' title={unavailable}>
                  Repository unavailable
                </p>
              )}
              <ul className='space-y-1 px-2 pb-2' aria-label={name}>
                {worktrees.map((entry) => (
                  <WorktreeRow
                    key={entry.root}
                    entry={entry}
                    selected={commonDir === activeRepositoryId && entry.root === selectedRoot}
                    disabled={busy || !!unavailable}
                    onSelect={() => onSelect(commonDir, entry.root)}
                  />
                ))}
              </ul>
            </section>
          )
        })}
      </nav>
    </aside>
  )
}
