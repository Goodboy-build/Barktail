import { expect, test } from 'vitest'

import { dividerSize, firstPane, minimumPaneSize, type PaneLayout, removePane, replaceNode, splitPane, swapPanes } from '../pane-layout'

const left: PaneLayout = {
  kind: 'pane',
  id: 'a'
}

const right: PaneLayout = {
  kind: 'pane',
  id: 'b'
}

function nestedLayout() {
  const root = splitPane(left, 'b', 'side-by-side')
  const layout = replaceNode(root, 'b', (node) => splitPane(node, 'c', 'stacked'))
  if (layout.kind !== 'split') {
    throw new Error('Expected a split')
  }

  return {
    ...layout,
    percent: 40
  }
}

test('closing a nested pane promotes its sibling without changing the outer divider', () => {
  const layout = nestedLayout()
  expect(removePane(layout, 'b')).toEqual({
    ...layout,
    first: left,
    second: {
      kind: 'pane',
      id: 'c'
    }
  })

  expect(removePane(left, 'a')).toBeNull()
})

test('swapping across splits keeps sizes and is reversible', () => {
  const layout = nestedLayout()
  const swapped = swapPanes(layout, 'a', 'c')
  expect(firstPane(swapped)).toBe('c')
  expect(swapPanes(swapped, 'a', 'c')).toEqual(layout)
  expect(firstPane(layout)).toBe('a')
  const { width, height } = minimumPaneSize(left)
  expect(minimumPaneSize(swapped)).toEqual({
    width: 2 * width + dividerSize,
    height: 2 * height + dividerSize
  })
})

test('splitting before a target puts the new pane first', () => {
  const layout = splitPane(right, 'a', 'stacked', true)
  expect(layout).toMatchObject({
    direction: 'stacked',
    first: left,
    second: right
  })
})
