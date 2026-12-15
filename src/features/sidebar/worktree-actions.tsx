import { Menu } from '@base-ui/react/menu'
import { Ellipsis } from 'lucide-react'

import type { SplitLayout } from '@/features/logs/log-types'

import { Button } from '@/components/ui/button'

interface WorktreeActionsProps {
  label: string
  pinned: boolean
  disabled: boolean
  onRename: () => void
  onPin: () => void
  onSplit?: (layout: SplitLayout) => void
  onSettings: () => void
}

export function WorktreeActions({ label, pinned, disabled, onRename, onPin, onSplit, onSettings }: WorktreeActionsProps) {
  const itemClass = 'cursor-default rounded-md px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent'

  return (
    <Menu.Root>
      <Menu.Trigger
        render={(
          <Button
            variant='ghost'
            size='icon'
            className='pointer-events-none absolute top-0 right-0 bg-accent text-muted-foreground opacity-0 duration-0 hover:bg-(--popover-accent) disabled:opacity-0 group-hover/worktree:pointer-events-auto group-hover/worktree:opacity-100 group-has-focus-visible/worktree:pointer-events-auto group-has-focus-visible/worktree:opacity-100 data-popup-open:pointer-events-auto data-popup-open:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100'
          />
        )}
        aria-label={'Worktree actions for ' + label}
        title='Worktree actions'
        disabled={disabled}
      >
        <Ellipsis aria-hidden='true' />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          align='end'
          sideOffset={4}
          className='z-30'
        >
          <Menu.Popup className='popover-surface min-w-36 rounded-lg border border-border bg-card p-1 shadow-xl shadow-black/60'>
            <Menu.Item
              className={itemClass}
              onClick={onRename}
            >Rename…</Menu.Item>
            <Menu.Item
              className={itemClass}
              onClick={onPin}
            >{pinned ? 'Unpin worktree' : 'Pin worktree'}</Menu.Item>
            <Menu.Item
              className={itemClass}
              onClick={onSettings}
            >Log directory override…</Menu.Item>
            <Menu.Item
              className={itemClass}
              disabled={!onSplit}
              onClick={() => onSplit?.('stacked')}
            >Add below</Menu.Item>
            <Menu.Item
              className={itemClass}
              disabled={!onSplit}
              onClick={() => onSplit?.('side-by-side')}
            >Add right</Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
