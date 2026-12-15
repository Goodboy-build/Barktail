import { AddRepositoryButton } from './add-repository-button'

interface WorkspaceEmptyStateProps {
  starting: boolean
  hasProjects: boolean
  hasWorktrees: boolean
  busy?: boolean
  onAdd?: () => void
}

export function WorkspaceEmptyState({ starting, hasProjects, hasWorktrees, busy = false, onAdd }: WorkspaceEmptyStateProps) {
  const workspaceTitle = hasProjects ? 'Select a worktree' : 'Live logs for Git worktrees'
  const title = starting ? 'Restoring projects…' : workspaceTitle
  const projectMessage = hasWorktrees ? 'Choose a checkout from the sidebar.' : 'The saved projects have no available checkouts.'

  return (
    <section className='grid flex-1 content-center justify-items-center gap-3 p-4 text-center'>
      <h2 className='text-2xl font-semibold'>{title}</h2>
      {!starting && (
        <p className='text-sm text-muted-foreground'>
          {hasProjects
            ? projectMessage
            : <>Add any checkout in a repository to follow its logs from <code>tmp/logs</code>.</>}
        </p>
      )}
      {!starting && !hasProjects && onAdd && <AddRepositoryButton
        className='mt-2'
        busy={busy}
        onAdd={onAdd}
      />}
    </section>
  )
}
