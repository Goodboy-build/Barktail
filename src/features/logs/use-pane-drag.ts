import { type MouseEvent, type PointerEvent, useRef, useState } from 'react'

import type { LogPaneId } from './log-types'

import { type PaneDropZone, paneDropZone } from './pane-layout'

type DropTarget = { pane: LogPaneId
  zone: PaneDropZone }

function targetAt(event: PointerEvent<HTMLButtonElement>, source: LogPaneId): DropTarget | null {
  const { clientX, clientY } = event
  const element = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-log-pane]')
  const pane = element?.dataset.logPane
  if (!element || !pane || pane === source) {
    return null
  }

  return {
    pane,
    zone: paneDropZone(element.getBoundingClientRect(), clientX, clientY)
  }
}

export function usePaneDrag(busy: boolean, onMove: (source: LogPaneId, target: LogPaneId, zone: PaneDropZone) => void) {
  const drag = useRef<{ pane: LogPaneId
    pointerId: number
    x: number
    y: number
    moved: boolean } | null>(null)

  const suppressClick = useRef(false)
  const [target, setTarget] = useState<DropTarget | null>(null)

  function start(event: PointerEvent<HTMLButtonElement>, pane: LogPaneId) {
    if (busy || event.button !== 0 || !event.isPrimary) {
      return
    }

    suppressClick.current = false
    drag.current = {
      pane,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false
    }

    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) {
      return
    }

    if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5) {
      return
    }

    current.moved = true
    const next = busy ? null : targetAt(event, current.pane)
    setTarget((previous) => previous?.pane === next?.pane && previous?.zone === next?.zone ? previous : next)
  }

  function finish(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current
    if (!current || current.pointerId !== event.pointerId) {
      return
    }

    drag.current = null
    suppressClick.current = current.moved
    setTarget(null)
    if (!current.moved || busy || event.type !== 'pointerup') {
      return
    }

    const next = targetAt(event, current.pane)
    if (next) {
      onMove(current.pane, next.pane, next.zone)
    }
  }

  function allowClick(event: MouseEvent<HTMLButtonElement>) {
    if (event.detail === 0 || !suppressClick.current) {
      return true
    }

    suppressClick.current = false
    return false
  }

  return {
    target,
    start,
    move,
    finish,
    allowClick
  }
}
