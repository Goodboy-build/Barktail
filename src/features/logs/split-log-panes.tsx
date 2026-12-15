import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

import { dividerSize, minimumPaneSize, type PaneLayout } from './pane-layout'

const minimum = 25
const maximum = 75

function clampPercent(percent: number) {
  return Math.max(minimum, Math.min(maximum, Math.round(percent)))
}

interface SplitLogPanesProps {
  split: Extract<PaneLayout, { kind: 'split' }>
  busy: boolean
  onResize: (percent: number) => void
  children: [ReactNode, ReactNode]
}

export function SplitLogPanes({ split, busy, onResize, children }: SplitLogPanesProps) {
  const [preview, setPreview] = useState<number | null>(null)
  const drag = useRef<{ pointerId: number
    start: number
    size: number
    percent: number
    current: number } | null>(null)

  const displayed = preview ?? split.percent
  const stacked = split.direction === 'stacked'
  const first = minimumPaneSize(split.first)
  const second = minimumPaneSize(split.second)
  const firstMin = stacked ? first.height : first.width
  const secondMin = stacked ? second.height : second.width
  const tracks = `minmax(${firstMin}px, ${displayed}fr) ${dividerSize}px minmax(${secondMin}px, ${100 - displayed}fr)`

  function coordinate(event: PointerEvent<HTMLDivElement>) {
    return stacked ? event.clientY : event.clientX
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (busy || event.button !== 0 || drag.current) {
      return
    }

    const handle = event.currentTarget
    const grid = handle.parentElement
    if (!grid) {
      return
    }

    const size = (stacked ? grid.clientHeight : grid.clientWidth) - dividerSize
    if (size <= 0) {
      return
    }

    const handleBounds = handle.getBoundingClientRect()
    const gridBounds = grid.getBoundingClientRect()
    const position = stacked ? handleBounds.top - gridBounds.top : handleBounds.left - gridBounds.left
    const percent = 100 * position / size
    drag.current = {
      pointerId: event.pointerId,
      start: coordinate(event),
      size,
      percent,
      current: split.percent
    }

    handle.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) {
      return
    }

    current.current = clampPercent(current.percent + 100 * (coordinate(event) - current.start) / current.size)
    setPreview(current.current)
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) {
      return
    }

    drag.current = null
    setPreview(null)
    onResize(current.current)
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (busy) {
      return
    }

    let next: number
    if (event.key === (stacked ? 'ArrowUp' : 'ArrowLeft')) {
      next = split.percent - 5
    } else if (event.key === (stacked ? 'ArrowDown' : 'ArrowRight')) {
      next = split.percent + 5
    } else if (event.key === 'Home') {
      next = minimum
    } else if (event.key === 'End') {
      next = maximum
    } else {
      return
    }

    event.preventDefault()
    onResize(clampPercent(next))
  }

  return (
    <div
      className='grid min-h-0 min-w-0 flex-1'
      data-layout={split.direction}
      data-split-id={split.id}
      style={{
        gridTemplateColumns: stacked ? 'minmax(0, 1fr)' : tracks,
        gridTemplateRows: stacked ? tracks : 'minmax(0, 1fr)',
      }}
    >
      {children[0]}
      <div
        role='separator'
        tabIndex={0}
        aria-label='Resize log panes'
        aria-orientation={stacked ? 'horizontal' : 'vertical'}
        aria-valuemin={minimum}
        aria-valuemax={maximum}
        aria-valuenow={displayed}
        aria-disabled={busy}
        title='Drag to resize panes'
        className={cn(
          'group grid touch-none select-none place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
          stacked ? 'cursor-row-resize' : 'cursor-col-resize',
        )}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onLostPointerCapture={finishDrag}
        onKeyDown={handleKey}
        onDoubleClick={() => {
          if (!busy) {
            onResize(50)
          }
        }}
      >
        <span className={cn(
          'rounded-full bg-border group-hover:bg-muted-foreground group-focus-visible:bg-primary',
          stacked ? 'h-0.5 w-8' : 'h-8 w-0.5',
        )}
        />
      </div>
      {children[1]}
    </div>
  )
}
