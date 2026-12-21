import { BarktailMark } from '@/components/barktail-mark'

import { AddRepositoryButtons } from './add-repository-button'

interface WorkspaceEmptyStateProps {
  hasProjects: boolean
  hasWorktrees: boolean
  busy?: boolean
  onAdd?: () => void
  onAddRemote?: () => void
  onAddCloud?: () => void
}

export function WorkspaceEmptyState({ hasProjects, hasWorktrees, busy = false, onAdd, onAddRemote, onAddCloud }: WorkspaceEmptyStateProps) {
  const title = hasProjects ? 'Select a worktree' : 'Logs for Git and Google Cloud'
  const projectMessage = hasWorktrees ? 'Choose a checkout from the sidebar.' : 'The saved projects have no available checkouts.'

  return (
    <section className='grid flex-1 content-center justify-items-center gap-3 p-4 text-center'>
      {!hasProjects && <BarktailMark className='mb-2 size-24' />}
      <h2 className='text-2xl font-semibold'>{title}</h2>
      <p className='text-sm text-muted-foreground'>
        {hasProjects
          ? projectMessage
          : <>Follow a Git checkout’s logs in <code>tmp/logs</code> or connect a Google Cloud project.</>}
      </p>
      {!hasProjects && onAdd && (
        <AddRepositoryButtons
          className='mt-2 flex-wrap justify-center'
          busy={busy}
          onAdd={onAdd}
          onAddRemote={onAddRemote}
          onAddCloud={onAddCloud}
        />
      )}
    </section>
  )
}
