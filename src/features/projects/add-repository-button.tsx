import { FolderOpen } from 'lucide-react'

import { Button } from '@/components/ui/button'

interface AddRepositoryButtonProps {
  busy: boolean
  onAdd: () => void
  className?: string
}

export function AddRepositoryButton({ busy, onAdd, className }: AddRepositoryButtonProps) {
  return (
    <Button
      className={className}
      disabled={busy}
      onClick={onAdd}
    >
      <FolderOpen aria-hidden='true' />
      Add repository…
    </Button>
  )
}
