import { FolderOpen, GitFork } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function AppToolbar({ busy, onAdd }: {
  busy: boolean
  onAdd: () => void
}) {
  return (
    <header className='flex h-14 shrink-0 items-center justify-between gap-4 border-b border-border bg-card px-4 md:px-6'>
      <h1 className='flex items-center gap-2 text-xl font-semibold'>
        <GitFork className='size-5 text-primary' aria-hidden='true' />
        Barktail
      </h1>
      <Button className='open-button' disabled={busy} onClick={onAdd}>
        <FolderOpen aria-hidden='true' />
        Add repository…
      </Button>
    </header>
  )
}
