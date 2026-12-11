export function WorkspaceEmptyState({ starting, hasProjects, hasWorktrees }: {
  starting: boolean
  hasProjects: boolean
  hasWorktrees: boolean
}) {
  const title = starting ? 'Restoring projects…' : hasProjects ? 'Select a worktree' : 'Live logs for Git worktrees'

  return (
    <section className='grid flex-1 content-center justify-items-center gap-3 p-4 text-center'>
      <h2 className='text-2xl font-semibold'>{title}</h2>
      {!starting && (
        <p className='text-sm text-muted-foreground'>
          {hasProjects
            ? hasWorktrees ? 'Choose a checkout from the sidebar.' : 'The saved projects have no available checkouts.'
            : <>Add any checkout in a repository to follow its logs from <code>tmp/logs</code>.</>}
        </p>
      )}
    </section>
  )
}
