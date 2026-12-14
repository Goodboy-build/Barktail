import { useState, type FocusEvent } from 'react'
import type { ActivityByRoot, Placement } from './sidebar-types'
import { placementOf } from './worktree-status'

export function useHeldPlacement(activity: ActivityByRoot, now: number) {
  const latest = placementOf(activity, now)
  // While the pointer or focus is in the sidebar, rows keep their group so they don't move under it.
  const [held, setHeld] = useState<Placement | null>(null)
  const [pointerInside, setPointerInside] = useState(false)
  const [focusInside, setFocusInside] = useState(false)

  function hold(pointer: boolean, focus: boolean) {
    setPointerInside(pointer)
    setFocusInside(focus)
    setHeld(pointer || focus ? (held ?? latest) : null)
  }

  return {
    placement: held ?? latest,
    holdHandlers: {
      onPointerEnter: () => hold(true, focusInside),
      onPointerLeave: () => hold(false, focusInside),
      onFocus: () => hold(pointerInside, true),
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          hold(pointerInside, false)
        }
      },
    },
  }
}
