import { Ellipsis } from 'lucide-react'

import type { SplitLayout } from '@/features/logs/log-types'
import type { ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

interface SidebarRowActionsProps {
  label: string
  title?: string
  disabled: boolean
  modal?: boolean
  onSplit?: (direction: SplitLayout) => void
  children: ReactNode
}

export function SidebarRowActions({ label, title, disabled, modal, onSplit, children }: SidebarRowActionsProps) {
  return (
    <DropdownMenu modal={modal}>
      <DropdownMenuTrigger
        render={(
          <Button
            variant='ghost'
            size='icon'
            className='sidebar-row-action w-9 pl-1 hover:bg-(--popover-accent) disabled:opacity-0 disabled:delay-0'
          />
        )}
        aria-label={label}
        title={title}
        disabled={disabled}
      >
        <Ellipsis aria-hidden='true' />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align='end'
        className='w-max max-w-(--available-width) min-w-36'
      >
        {children}
        <DropdownMenuItem
          disabled={!onSplit}
          onClick={() => onSplit?.('stacked')}
        >Add below</DropdownMenuItem>
        <DropdownMenuItem
          disabled={!onSplit}
          onClick={() => onSplit?.('side-by-side')}
        >Add right</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
