import type { ComponentProps, ReactElement, ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface SidebarRowProps {
  label: string
  icon: ReactNode
  selected?: boolean
  description?: string
  metadata?: ReactNode
  buttonProps: Omit<ComponentProps<typeof Button>, 'variant' | 'size' | 'children' | 'aria-current'>
  renderButton?: (button: ReactElement) => ReactElement
  actions?: ReactNode
  children?: ReactNode
}

export function SidebarRow({ label, icon, selected, description, metadata, buttonProps, renderButton, actions, children }: SidebarRowProps) {
  const { className, ...props } = buttonProps
  const hasMetadata = metadata != null && typeof metadata !== 'boolean'
  const button = (
    <Button
      {...props}
      variant='ghost'
      className={cn(
        'sidebar-row-button h-8 w-full min-w-0 justify-start gap-2 px-2 text-left aria-disabled:opacity-50 aria-[current=true]:font-semibold aria-[current=true]:text-primary [&_svg]:size-3.5',
        actions && !hasMetadata && 'pr-9',
        className
      )}
      aria-current={selected ? 'true' : undefined}
    >
      {icon}
      <span
        className='min-w-0 flex-1 truncate'
        dir='auto'
      >{label}</span>
      {description && <span className='sr-only'>{description}</span>}
      {hasMetadata && (
        <span
          aria-hidden='true'
          className='sidebar-row-meta w-7 shrink-0 truncate text-right text-[11px] font-normal tabular-nums'
        >{metadata}</span>
      )}
    </Button>
  )

  return (
    <li>
      <div
        className='sidebar-row'
        data-selected={selected ? '' : undefined}
      >
        {renderButton ? renderButton(button) : button}
        {actions}
      </div>
      {children}
    </li>
  )
}
