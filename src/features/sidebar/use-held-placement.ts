import { useState, type FocusEvent } from 'react'
import type { ActivityByRoot, Placement } from './sidebar-types'
import { placementOf } from './worktree-status'

/**
 * Where each worktree sits in the sidebar. While the pointer or keyboard focus is in the sidebar,
 * each row keeps the group and fold it was in, so rows don't move under the cursor or lose focus.
 * Git colours and ages still update. Spread `holdHandlers` on the element that holds the rows.
 */
export function useHeldPlacement(activity: ActivityByRoot, now: number) {
  const latest = placementOf(activity, now)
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
