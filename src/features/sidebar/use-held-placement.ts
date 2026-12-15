import { type FocusEvent, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'

import type { ActivityByRoot, Placement } from './sidebar-types'

import { placementOf } from './worktree-status'

export function useHeldPlacement(activity: ActivityByRoot, now: number) {
  const latest = useMemo(() => placementOf(activity, now), [activity, now])
  // While the pointer or focus is in the sidebar, rows keep their group so they don't move under it.
  const [held, setHeld] = useState<Placement | null>(null)
  const [pointerInside, setPointerInside] = useState(false)
  const [focusInside, setFocusInside] = useState(false)
  const focused = useRef<Element | null>(null)

  function hold(pointer: boolean, focus: boolean) {
    setPointerInside(pointer)
    setFocusInside(focus)
    setHeld(pointer || focus ? (held ?? latest) : null)
  }

  const releaseRemovedFocus = useEffectEvent(() => {
    if (focusInside && !focused.current?.isConnected) {
      hold(pointerInside, false)
    }
  })

  // React sends no blur when the focused element is removed, so check after each refresh.
  useEffect(() => releaseRemovedFocus(), [activity])

  return {
    placement: held ?? latest,
    holdHandlers: {
      onPointerEnter: () => hold(true, focusInside),
      onPointerLeave: () => hold(false, focusInside),
      onFocus: (event: FocusEvent<HTMLElement>) => {
        focused.current = event.target
        hold(pointerInside, true)
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          hold(pointerInside, false)
        }
      },
    },
  }
}
