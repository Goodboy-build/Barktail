import { Menu } from '@base-ui/react/menu'
import { Ellipsis } from 'lucide-react'

import { Button } from '@/components/ui/button'

interface ProjectActionsProps {
  name: string
  busy: boolean
  reconnect: boolean
  onSettings: () => void
  onRefresh: () => void
  onRemove: () => void
}

export function ProjectActions({ name, busy, reconnect, onSettings, onRefresh, onRemove }: ProjectActionsProps) {
  const itemClass = 'cursor-default rounded-md px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent'

  return (
    <Menu.Root>
      <Menu.Trigger
        render={(
          <Button
            variant='ghost'
            size='icon'
          />
        )}
        aria-label={'Project actions for ' + name}
        title='Project actions'
        disabled={busy}
      >
        <Ellipsis aria-hidden='true' />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner
          align='end'
          sideOffset={4}
          className='z-30'
        >
          <Menu.Popup className='popover-surface min-w-40 rounded-lg border border-border bg-card p-1 shadow-xl shadow-black/60'>
            <Menu.Item
              className={itemClass}
              onClick={onSettings}
            >Log directories…</Menu.Item>
            <Menu.Item
              className={itemClass}
              onClick={onRefresh}
            >{reconnect ? 'Reconnect' : 'Refresh worktrees'}</Menu.Item>
            <Menu.Item
              className={itemClass}
              onClick={onRemove}
            >Remove from sidebar</Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
