import { GripHorizontal, X } from 'lucide-react'

import type { usePaneDrag } from './use-pane-drag'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface PaneHeaderProps {
  pane: string
  label?: string
  atTop: boolean
  hasMacTitleBar: boolean
  split: boolean
  active: boolean
  busy: boolean
  paneDrag: ReturnType<typeof usePaneDrag>
  onSelect: () => void
  onClose: () => void
}

export function PaneHeader({ pane, label, atTop, hasMacTitleBar, split, active, busy, paneDrag, onSelect, onClose }: PaneHeaderProps) {
  const paneName = label ?? 'Empty log pane'
  return (
    <div
      className={cn(
        'flex shrink-0 items-center justify-between gap-2 select-none',
        atTop ? 'h-titlebar pt-2' : 'h-9 pb-1'
      )}
      data-pane-header=''
      data-tauri-drag-region={atTop && hasMacTitleBar ? 'deep' : undefined}
    >
      {split
        ? (
          <>
            <Button
              variant='ghost'
              aria-label={'Select pane for ' + paneName}
              aria-pressed={active}
              title='Drag to rearrange panes'
              className='h-7 min-w-0 shrink cursor-grab touch-none justify-start gap-1 px-1 text-xs text-muted-foreground active:cursor-grabbing aria-pressed:font-semibold aria-pressed:text-primary'
              disabled={busy}
              onPointerDown={(event) => paneDrag.start(event, pane)}
              onPointerMove={paneDrag.move}
              onPointerUp={paneDrag.finish}
              onPointerCancel={paneDrag.finish}
              onLostPointerCapture={paneDrag.finish}
              onClick={(event) => {
                if (paneDrag.allowClick(event)) {
                  onSelect()
                }
              }}
            >
              <GripHorizontal aria-hidden='true' />
              <span className='truncate'>{paneName}</span>
            </Button>
            <Button
              variant='ghost'
              size='icon'
              className='size-7 text-muted-foreground'
              aria-label={'Close pane for ' + paneName}
              title='Close pane'
              disabled={busy}
              onClick={onClose}
            >
              <X aria-hidden='true' />
            </Button>
          </>
        )
        : (
          <span className='truncate px-2 text-xs font-semibold'>{label}</span>
        )}
    </div>
  )
}
