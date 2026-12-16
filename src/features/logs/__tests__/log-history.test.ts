import { expect, test } from 'vitest'

import type { HistoryDirection, LogHistory } from '../log-history'

import { HISTORY_LIMIT, mergeHistory, nextLivePage, resumeLive, startHistory } from '../log-history'

function row(index: number, source = 'app.log') {
  return {
    id: index,
    source,
    text: 'repeated',
    position: {
      file: source,
      start: index * 10,
      end: index * 10 + 10,
      check: 1
    }
  }
}

test('history starts at the latest continuous preview and includes only enabled sources', () => {
  const files = ['app.log', 'worker.log', 'api.log', 'missing.log']
  const selection = new Set(['app.log', 'api.log', 'missing.log'])
  const history = startHistory(files, selection, [
    row(0), row(1), row(4, 'worker.log'), row(0, 'api.log'), row(8), row(9)
  ])

  expect([...history.older.keys()]).toEqual(['app.log', 'missing.log'])
  expect(history.older.get('app.log')?.anchor).toEqual(row(8).position)
  expect(history.older.get('missing.log')?.anchor).toBeNull()
  expect(history.lines.map((line) => line.id)).toEqual([0, 8, 9])
  expect(startHistory(files, new Set(), [row(100)]).older.size).toBe(0)
})

test('paging through more than a window in both directions skips no lines and preserves row keys', () => {
  const disk = Array.from({ length: 7200 }, (_, index) => row(index))
  let history = startHistory(['app.log'], null, disk.slice(-100))
  let id = disk.length
  const pageSize = 32
  function page(previous: LogHistory, direction: HistoryDirection) {
    const request = previous[direction].get('app.log')!
    const index = request.anchor!.start / 10
    const offset = Number(request.inclusive)
    const records = direction === 'older'
      ? disk.slice(Math.max(0, index + offset - pageSize), index + offset)
      : disk.slice(index + 1 - offset, index + 1 - offset + pageSize)

    return mergeHistory(previous, direction, [request], records, () => id++)
  }

  for (let count = 0; count < Math.ceil((disk.length - 100) / pageSize); count++) {
    const first = history.lines[0]
    history = page(history, 'older')
    expect(history.lines.length).toBeLessThanOrEqual(HISTORY_LIMIT)
    expect(history.lines[Math.min(first.position.start / 10, pageSize)]).toBe(first)
  }

  expect(history.older.size).toBe(0)
  expect(history.lines[0].position.start).toBe(0)
  for (let count = 0; count < Math.ceil((disk.length - HISTORY_LIMIT) / pageSize); count++) {
    history = page(history, 'newer')
  }

  expect(history.newer.size).toBe(0)
  expect(history.lines.map((line) => line.position)).toEqual(disk.slice(-HISTORY_LIMIT).map((line) => line.position))
})

test('scrolling back restores interleaved live rows with their original keys and order', () => {
  const live = Array.from({ length: HISTORY_LIMIT }, (_, id) => ({
    ...row(Math.floor(id / 2) + 64, id % 2 ? 'worker.log' : 'app.log'),
    id
  }))

  const files = ['app.log', 'worker.log']
  let history = startHistory(files, null, live)
  let id = HISTORY_LIMIT
  for (const start of [48, 32]) {
    const records = files.flatMap((source) => Array.from({ length: 16 }, (_, i) => row(start + i, source)))
    history = mergeHistory(history, 'older', [...history.older.values()], records, () => id++)
  }

  expect(history.lines.at(-1)).toBe(live.at(-65))
  history = nextLivePage(history, live)
  expect(history.lines.at(-1)).toBe(live.at(-33))
  history = nextLivePage(history, live)
  expect(history.lines.every((line, index) => line === live[index])).toBe(true)
  expect(history.newer.size).toBe(0)
  expect(nextLivePage(history, live).lines).toBe(history.lines)
})

test('Follow latest keeps the starting rows and includes a burst of arrivals in one bounded window', () => {
  const rows = Array.from({ length: 420 }, (_, index) => row(index))
  const initial = startHistory(['app.log'], null, rows.slice(100, 200))
  let id = rows.length
  const older = mergeHistory(initial, 'older', [...initial.older.values()], rows.slice(68, 100), () => id++)
  const resumed = resumeLive(older, rows.slice(100))
  expect(resumed?.live).toBe(true)
  expect(resumed?.lines[0]).toBe(older.lines[0])
  expect(resumed?.lines.at(-1)).toBe(rows.at(-1))
  expect(resumed?.lines).toHaveLength(352)
})

test('a live buffer overrun is bridged from disk before appending cached lines', () => {
  const initial = startHistory(['app.log'], null, [row(0)])
  const live = Array.from({ length: HISTORY_LIMIT }, (_, index) => row(10 + index))
  expect(resumeLive(initial, live)).toBeNull()
  const gap = nextLivePage(initial, live)
  expect(gap.newer.get('app.log')?.anchor).toEqual(row(0).position)
  const records = Array.from({ length: 32 }, (_, index) => row(1 + index))
  let id = 4_000
  const filled = mergeHistory(gap, 'newer', [...gap.newer.values()], records, () => id++)
  expect(filled.lines).toHaveLength(10)
  const next = nextLivePage(filled, live)
  expect(next.lines).toHaveLength(42)
  expect(next.lines[10]).toBe(live[0])
  expect(next.lines.every((line, index) => line.position.start === index * 10)).toBe(true)
})

test('a first live batch overlapping a read from EOF appears just once', () => {
  const initial = startHistory(['app.log'], null, [])
  const history = mergeHistory(initial, 'older', [...initial.older.values()], [row(0)], () => 10)
  const next = nextLivePage(history, [row(0), row(1)])
  expect(next.lines.map((line) => line.id)).toEqual([10, 1])
})
