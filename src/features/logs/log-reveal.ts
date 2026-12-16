import type { ExpandedLog } from './log-row'

export function atLogBottom(element: Pick<HTMLElement, 'scrollHeight' | 'clientHeight' | 'scrollTop'>) {
  // WebKit can report fractional scroll offsets against integer element sizes.
  return element.scrollHeight - element.clientHeight - element.scrollTop <= 1
}

export interface PendingLogReveal {
  request: symbol
  reveal: () => void
}

export function revealInspectedLogs(pendingReveals: Map<number, PendingLogReveal>, expanded: ReadonlyMap<number, ExpandedLog>) {
  for (const [lineId, { request, reveal }] of pendingReveals) {
    const entry = expanded.get(lineId)
    const isCurrent = entry?.request === request
    if (isCurrent && !entry.inspection) {
      continue
    }

    pendingReveals.delete(lineId)
    if (isCurrent) {
      reveal()
    }
  }
}

interface VerticalBounds {
  top: number
  bottom: number
  height: number
}

export function getLogHeaderScrollOffset(header: VerticalBounds, viewport: VerticalBounds) {
  if (header.height > viewport.height) {
    // Keep the bottom of an oversized header visible next to its details.
    if (header.bottom > viewport.top && header.bottom <= viewport.bottom) {
      return 0
    }

    return header.bottom - viewport.bottom
  }

  return header.top < viewport.top
    ? header.top - viewport.top
    : Math.max(0, header.bottom - viewport.bottom)
}
