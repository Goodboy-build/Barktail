import type { LogPaneId, SplitLayout } from './log-types'

export type PaneLayout = { kind: 'pane'
  id: LogPaneId } | {
    kind: 'split'
    id: string
    direction: SplitLayout
    percent: number
    first: PaneLayout
    second: PaneLayout
  }

export type PaneDropZone = 'top' | 'bottom' | 'left' | 'right' | 'center'

export function paneDropZone(bounds: DOMRect, x: number, y: number): PaneDropZone {
  const across = (x - bounds.left) / bounds.width
  const down = (y - bounds.top) / bounds.height
  const edges = [['left', across], ['right', 1 - across], ['top', down], ['bottom', 1 - down]] as const
  let closest: PaneDropZone = 'center'
  let distance = 0.25
  for (const [edge, offset] of edges) {
    if (offset >= distance) {
      continue
    }

    closest = edge
    distance = offset
  }

  return closest
}

export const dividerSize = 12

export function minimumPaneSize(node: PaneLayout): { width: number
  height: number } {
  if (node.kind === 'pane') {
    return {
      width: 144,
      height: 216
    }
  }

  const first = minimumPaneSize(node.first)
  const second = minimumPaneSize(node.second)
  return node.direction === 'stacked'
    ? {
      width: Math.max(first.width, second.width),
      height: first.height + second.height + dividerSize
    }
    : {
      width: first.width + second.width + dividerSize,
      height: Math.max(first.height, second.height)
    }
}

export function newLayoutId() {
  return 'layout-' + crypto.getRandomValues(new Uint32Array(4)).join('-')
}

export function replaceNode(node: PaneLayout, id: string, replace: (target: PaneLayout) => PaneLayout): PaneLayout {
  if (node.id === id) {
    return replace(node)
  }

  if (node.kind === 'pane') {
    return node
  }

  return {
    ...node,
    first: replaceNode(node.first, id, replace),
    second: replaceNode(node.second, id, replace)
  }
}

export function splitPane(target: PaneLayout, added: LogPaneId, direction: SplitLayout, before = false): PaneLayout {
  const pane: PaneLayout = {
    kind: 'pane',
    id: added
  }

  return {
    kind: 'split',
    id: newLayoutId(),
    direction,
    percent: 50,
    first: before ? pane : target,
    second: before ? target : pane,
  }
}

export function removePane(node: PaneLayout, id: LogPaneId): PaneLayout | null {
  if (node.kind === 'pane') {
    return node.id === id ? null : node
  }

  const first = removePane(node.first, id)
  const second = removePane(node.second, id)
  if (!first) {
    return second
  }

  if (!second) {
    return first
  }

  return {
    ...node,
    first,
    second
  }
}

export function swapPanes(node: PaneLayout, source: LogPaneId, target: LogPaneId): PaneLayout {
  if (node.kind === 'pane') {
    if (node.id === source) {
      return {
        ...node,
        id: target
      }
    }

    if (node.id === target) {
      return {
        ...node,
        id: source
      }
    }

    return node
  }

  return {
    ...node,
    first: swapPanes(node.first, source, target),
    second: swapPanes(node.second, source, target)
  }
}

export function firstPane(node: PaneLayout): LogPaneId {
  return node.kind === 'pane' ? node.id : firstPane(node.first)
}
