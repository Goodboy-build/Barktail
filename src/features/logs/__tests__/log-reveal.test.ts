import { describe, expect, it, vi } from 'vitest'

import type { ExpandedLog } from '../log-row'

import { atLogBottom, getLogHeaderScrollOffset, revealInspectedLogs } from '../log-reveal'

it('detects a small scroll away from the latest line and tolerates fractional offsets at the bottom', () => {
  const viewport = {
    scrollHeight: 3200,
    clientHeight: 500,
    scrollTop: 2696
  }

  expect(atLogBottom(viewport)).toBe(false)
  viewport.scrollTop = 2699.5
  expect(atLogBottom(viewport)).toBe(true)
  viewport.scrollTop = 2700
  expect(atLogBottom(viewport)).toBe(true)
})

function expandedLog(): ExpandedLog {
  return {
    request: Symbol(),
    expandAll: false,
    toggledFields: new Set<string>(),
  }
}

describe('revealInspectedLogs', () => {
  it('reveals each entry once as its inspection finishes out of order', () => {
    const first = expandedLog()
    const second = expandedLog()
    const revealFirst = vi.fn()
    const revealSecond = vi.fn()
    const pending = new Map([
      [1, {
        request: first.request,
        reveal: revealFirst
      }],
      [2, {
        request: second.request,
        reveal: revealSecond
      }],
    ])

    revealInspectedLogs(pending, new Map([[1, first], [2, second]]))
    expect(revealFirst).not.toHaveBeenCalled()
    expect(revealSecond).not.toHaveBeenCalled()

    const inspectedSecond: ExpandedLog = {
      ...second,
      inspection: { error: 'Could not inspect entry' },
    }

    revealInspectedLogs(pending, new Map([[1, first], [2, inspectedSecond]]))
    expect(revealFirst).not.toHaveBeenCalled()
    expect(revealSecond).toHaveBeenCalledTimes(1)

    const inspectedFirst: ExpandedLog = {
      ...first,
      inspection: {
        detail: {
          message: 'First entry',
          timestamp: null,
          logName: null,
          resource: null,
          trace: null,
          json: { kind: 'null' },
        },
      },
    }

    revealInspectedLogs(pending, new Map([[1, inspectedFirst], [2, inspectedSecond]]))
    expect(revealFirst).toHaveBeenCalledTimes(1)
    expect(revealSecond).toHaveBeenCalledTimes(1)
    expect(pending.size).toBe(0)
  })

  it('discards pending reveals for closed and replaced entries', () => {
    const revealClosed = vi.fn()
    const revealReplaced = vi.fn()
    const pending = new Map([
      [1, {
        request: Symbol(),
        reveal: revealClosed
      }],
      [2, {
        request: Symbol(),
        reveal: revealReplaced
      }],
    ])

    revealInspectedLogs(pending, new Map([[2, expandedLog()]]))
    expect(pending.size).toBe(0)
    expect(revealClosed).not.toHaveBeenCalled()
    expect(revealReplaced).not.toHaveBeenCalled()
  })
})

function bounds(top: number, bottom: number) {
  return {
    top,
    bottom,
    height: bottom - top,
  }
}

describe('getLogHeaderScrollOffset', () => {
  const viewport = bounds(100, 400)

  it('scrolls by the full clipped portion of a wrapped header', () => {
    expect(getLogHeaderScrollOffset(bounds(340, 448), viewport)).toBe(48)
  })

  it('brings the top of a partially visible header into view', () => {
    expect(getLogHeaderScrollOffset(bounds(85, 180), viewport)).toBe(-15)
  })

  it('leaves a fully visible header in place', () => {
    expect(getLogHeaderScrollOffset(bounds(102, 210), viewport)).toBe(0)
  })

  it('shows the bottom of a header taller than the viewport', () => {
    expect(getLogHeaderScrollOffset(bounds(80, 460), viewport)).toBe(60)
    expect(getLogHeaderScrollOffset(bounds(-140, 240), viewport)).toBe(0)
  })
})
