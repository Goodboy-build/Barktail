import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface AddRepositoryButtonProps {
  busy: boolean
  onAdd: () => void
  className?: string
}

export function AddRepositoryButton({ busy, onAdd, className }: AddRepositoryButtonProps) {
  return (
    <Button
      className={cn(
        'bg-gold font-semibold text-frame inset-shadow-[0_1px_0_#ffffff60] hover:bg-[#ffca82]',
        className,
      )}
      disabled={busy}
      onClick={onAdd}
    >
      <svg
        viewBox='0 0 24 24'
        fill='currentColor'
        aria-hidden='true'
      >
        <path d='M8.7 3.3 10.6 1.4a2 2 0 0 1 2.8 0l9.2 9.2a2 2 0 0 1 0 2.8l-9.2 9.2a2 2 0 0 1-2.8 0l-9.2-9.2a2 2 0 0 1 0-2.8l5.9-5.9 1.77 1.77A2 2 0 0 0 10 8.73v6.54a2 2 0 1 0 2 0V9.41l2.07 2.07a2 2 0 1 0 1.41-1.41l-2.55-2.55a2 2 0 0 0-2.41-2.45Z' />
      </svg>
      Add repository…
    </Button>
  )
}
