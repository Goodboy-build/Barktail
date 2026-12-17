import { useState } from 'react'
import { ChevronDown, Server } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

function LocalRepositoryLabel() {
  return (
    <>
      <svg
        viewBox='0 0 24 24'
        fill='currentColor'
        aria-hidden='true'
      >
        <path d='M8.7 3.3 10.6 1.4a2 2 0 0 1 2.8 0l9.2 9.2a2 2 0 0 1 0 2.8l-9.2 9.2a2 2 0 0 1-2.8 0l-9.2-9.2a2 2 0 0 1 0-2.8l5.9-5.9 1.77 1.77A2 2 0 0 0 10 8.73v6.54a2 2 0 1 0 2 0V9.41l2.07 2.07a2 2 0 1 0 1.41-1.41l-2.55-2.55a2 2 0 0 0-2.41-2.45Z' />
      </svg>
      Add repository…
    </>
  )
}

interface AddRepositoryButtonsProps {
  busy: boolean
  onAdd: () => void
  onAddRemote?: () => void
  className?: string
}

export function AddRepositoryButtons({ busy, onAdd, onAddRemote, className }: AddRepositoryButtonsProps) {
  return (
    <div className={cn('flex gap-2', className)}>
      <Button
        variant='gold'
        disabled={busy}
        onClick={onAdd}
      >
        <LocalRepositoryLabel />
      </Button>
      {onAddRemote && (
        <Button
          variant='ghost'
          className='border border-border'
          aria-haspopup='dialog'
          disabled={busy}
          onClick={onAddRemote}
        >
          <Server aria-hidden='true' />
          Add via SSH…
        </Button>
      )}
    </div>
  )
}

interface AddRepositorySplitButtonProps {
  busy: boolean
  onAdd: () => void
  onAddRemote: () => void
}

export function AddRepositorySplitButton({ busy, onAdd, onAddRemote }: AddRepositorySplitButtonProps) {
  const [remote, setRemote] = useState(false)

  return (
    <div
      role='group'
      aria-label='Add repository'
      className='flex'
    >
      <Button
        variant='gold'
        className='min-w-0 flex-1 rounded-r-none px-1 focus-visible:z-10 max-md:gap-1 max-md:text-xs'
        disabled={busy}
        aria-haspopup={remote ? 'dialog' : undefined}
        onClick={remote ? onAddRemote : onAdd}
      >
        {remote
          ? (
            <>
              <Server aria-hidden='true' />
              Add via SSH…
            </>
          )
          : <LocalRepositoryLabel />}
      </Button>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger
          aria-label='Choose how to add a repository'
          disabled={busy}
          render={(
            <Button
              variant='gold'
              className='w-9 rounded-l-none border-l border-frame/25 px-0 focus-visible:z-10 aria-expanded:bg-[#ffca82]'
            />
          )}
        >
          <ChevronDown aria-hidden='true' />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side='top'
          align='end'
          sideOffset={6}
          className='w-60'
        >
          <DropdownMenuRadioGroup
            className='divide-y divide-border'
            value={remote ? 'ssh' : 'folder'}
            onValueChange={(value) => setRemote(value === 'ssh')}
          >
            <DropdownMenuRadioItem
              value='folder'
              closeOnClick
            >
              <span>
                <span className='block text-sm font-medium'>Local folder</span>
                <span className='text-muted-foreground'>Choose a checkout on this Mac.</span>
              </span>
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem
              value='ssh'
              closeOnClick
            >
              <span>
                <span className='block text-sm font-medium'>Remote via SSH</span>
                <span className='text-muted-foreground'>Browse a checkout on another device.</span>
              </span>
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
