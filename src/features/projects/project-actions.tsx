import { Menu } from '@base-ui/react/menu'
import { Ellipsis } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function ProjectActions({ name, busy, onSettings, onRefresh, onRemove }: {
  name: string
  busy: boolean
  onSettings: () => void
  onRefresh: () => void
  onRemove: () => void
}) {
  const itemClass = 'cursor-default rounded-md px-2 py-1.5 text-xs outline-none data-highlighted:bg-accent'

  return (
    <Menu.Root>
      <Menu.Trigger
        render={<Button variant='ghost' size='icon' />}
        aria-label={'Project actions for ' + name}
        title='Project actions'
        disabled={busy}
      >
        <Ellipsis aria-hidden='true' />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align='end' sideOffset={4} className='z-20'>
          <Menu.Popup className='min-w-40 rounded-lg border border-border bg-card p-1 shadow-lg'>
            <Menu.Item className={itemClass} onClick={onSettings}>Log directories…</Menu.Item>
            <Menu.Item className={itemClass} onClick={onRefresh}>Refresh worktrees</Menu.Item>
            <Menu.Item className={itemClass} onClick={onRemove}>Remove from sidebar</Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
