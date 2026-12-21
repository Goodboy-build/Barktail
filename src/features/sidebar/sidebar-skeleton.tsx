const ROW_WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3', 'w-5/6', 'w-1/2', 'w-3/5']

export function SidebarSkeleton() {
  return (
    <div
      className='min-h-0 flex-1 overflow-hidden'
      role='status'
    >
      <span className='sr-only'>Loading worktrees…</span>
      <div
        className='motion-safe:animate-pulse'
        aria-hidden='true'
      >
        <div className='flex min-h-10.5 items-center gap-2 pr-2 pl-3 md:pl-4'>
          <div className='size-4 shrink-0 rounded bg-accent' />
          <div className='h-3.5 w-1/3 rounded bg-accent' />
        </div>
        <div className='sidebar-row-list px-2 pt-1'>
          {ROW_WIDTHS.map((width, index) => (
            <div
              key={index}
              className='flex h-8 items-center gap-2 px-2'
            >
              <div className='size-3.5 shrink-0 rounded bg-accent' />
              <div className='min-w-0 flex-1'>
                <div className={'h-3 rounded bg-accent ' + width} />
              </div>
              <div className='h-3 w-5 shrink-0 rounded bg-accent' />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
