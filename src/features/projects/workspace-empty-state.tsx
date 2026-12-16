import { BarktailMark } from '@/components/barktail-mark'

import { AddRepositoryButtons } from './add-repository-button'

interface WorkspaceEmptyStateProps {
  hasProjects: boolean
  hasWorktrees: boolean
  busy?: boolean
  onAdd?: () => void
  onAddRemote?: () => void
}

export function WorkspaceEmptyState({ hasProjects, hasWorktrees, busy = false, onAdd, onAddRemote }: WorkspaceEmptyStateProps) {
  const title = hasProjects ? 'Select a worktree' : 'Live logs for Git worktrees'
  const projectMessage = hasWorktrees ? 'Choose a checkout from the sidebar.' : 'The saved projects have no available checkouts.'

  return (
    <section className='grid flex-1 content-center justify-items-center gap-3 p-4 text-center'>
      {!hasProjects && <BarktailMark className='mb-2 size-24' />}
      <h2 className='text-2xl font-semibold'>{title}</h2>
      <p className='text-sm text-muted-foreground'>
        {hasProjects
          ? projectMessage
          : <>Add any checkout in a repository to follow its logs from <code>tmp/logs</code>.</>}
      </p>
      {!hasProjects && onAdd && (
        <AddRepositoryButtons
          className='mt-2 flex-wrap justify-center'
          busy={busy}
          onAdd={onAdd}
          onAddRemote={onAddRemote}
        />
      )}
    </section>
  )
}
