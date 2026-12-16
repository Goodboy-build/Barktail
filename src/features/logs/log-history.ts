import type { LogLine } from './log-types'
import type { HistoryRequest, StreamedLogLine } from '@/lib/bindings'

export const HISTORY_LIMIT = 3_000
export const HISTORY_SOURCES = 16
const LIVE_PAGE_LINES = 32
export type HistoryDirection = 'older' | 'newer'

export interface LogHistory {
  lines: LogLine[]
  older: Map<string, HistoryRequest>
  newer: Map<string, HistoryRequest>
  ends: Map<string, number>
  liveId: number
  live: boolean
  loading: HistoryDirection | null
  error: string | null
}

export function startHistory(
  files: string[], selection: ReadonlySet<string> | null, live: LogLine[], visible = live
): LogHistory {
  const older = new Map<string, HistoryRequest>()
  for (const source of files) {
    if (!selection || selection.has(source)) {
      older.set(source, {
        source,
        anchor: null,
        inclusive: false
      })
    }
  }

  // A resumed file can have a gap between retained rows and its latest preview.
  // Start at the contiguous suffix so paging recovers the gap exactly once.
  const ends = new Map<string, number>()
  const lines: LogLine[] = []
  for (let index = visible.length - 1; index >= 0; index--) {
    const line = visible[index]
    const request = older.get(line.source)
    if (!request) {
      continue
    }

    const { anchor } = request
    if (anchor && (anchor.file !== line.position.file || anchor.start !== line.position.end)) {
      continue
    }

    if (!anchor) {
      ends.set(line.source, line.position.end)
    }

    request.anchor = line.position
    lines.push(line)
  }

  for (const [source, request] of older) {
    if (request.anchor?.start === 0) {
      older.delete(source)
    }
  }

  return {
    lines: lines.reverse(),
    older,
    newer: new Map(),
    ends,
    liveId: live.at(-1)?.id ?? -1,
    live: false,
    loading: null,
    error: null
  }
}

// Evicting rows from the bottom of a full window doesn't necessarily evict
// them from the live buffer. Reuse the original rows in arrival order when
// every boundary is still there, even if several files are interleaved.
function cachedNewerPage(history: LogHistory, live: LogLine[]): LogHistory {
  const found = new Set<string>()
  const page: LogLine[] = []
  const newer = new Map<string, HistoryRequest>()
  for (const row of live) {
    if (row.id > history.liveId) {
      break
    }

    const { source, position } = row
    const request = history.newer.get(source)
    if (request?.inclusive && request.anchor === position) {
      found.add(source)
    }

    if (found.has(source)) {
      if (page.length < LIVE_PAGE_LINES) {
        page.push(row)
      } else if (!newer.has(source)) {
        newer.set(source, {
          source,
          anchor: position,
          inclusive: true
        })
      }
    }
  }

  if (found.size !== history.newer.size) {
    return history
  }

  return {
    ...history,
    ...extendWindow(history, page, true),
    newer,
    error: null
  }
}

// While reading, new arrivals stay in the live buffer. Rejoin it a page at
// a time, keeping both the row keys and the order in which the lines arrived.
export function nextLivePage(history: LogHistory, live: LogLine[], limit = LIVE_PAGE_LINES): LogHistory {
  if (history.newer.size) {
    return cachedNewerPage(history, live)
  }

  const first = live.findIndex((line) => line.id > history.liveId)
  if (first === -1) {
    return {
      ...history,
      live: true,
      error: null
    }
  }

  // A busy file may have filled the entire live buffer while we were away.
  // Page through the missing interval on disk before showing cached rows.
  if (first === 0 && live.length === HISTORY_LIMIT) {
    const anchors = new Map(history.lines.map(({ source, position }) => [source, position]))
    const newer = new Map<string, HistoryRequest>()
    const ends = new Map(history.ends)
    for (const { source, position } of live) {
      const anchor = anchors.get(source)
      anchors.delete(source)
      if (anchor && anchor.file === position.file && anchor.end === ends.get(source) && anchor.end < position.start) {
        newer.set(source, {
          source,
          anchor,
          inclusive: false
        })

        ends.set(source, position.start)
      }
    }

    if (newer.size) {
      return {
        ...history,
        newer,
        ends
      }
    }
  }

  const incoming = live.slice(first, first + limit)
  // An initial read from EOF can overlap the first live batch for an
  // empty pane. Only suppress a line if its file and byte range match.
  const page = incoming.filter(({ source, position }) => {
    if (position.end > (history.ends.get(source) ?? 0)) {
      return true
    }

    return !history.lines.some((row) => row.source === source && row.position.file === position.file
      && row.position.start === position.start && row.position.end === position.end && row.position.check === position.check)
  })

  const ends = new Map(history.ends)
  for (const line of page) {
    ends.set(line.source, line.position.end)
  }

  return {
    ...history,
    ...extendWindow(history, page, true),
    liveId: incoming[incoming.length - 1].id,
    ends,
    error: null
  }
}

// Keep the rows under the viewport when Follow latest is clicked. If a
// gap needs disk reads, go directly to the live buffer instead of paging it in.
export function resumeLive(history: LogHistory | null, live: LogLine[]): LogHistory | null {
  if (!history || history.live) {
    return history
  }

  if (history.newer.size || history.loading || history.error) {
    return null
  }

  const next = nextLivePage(history, live, HISTORY_LIMIT)
  return next.newer.size
    ? null
    : {
      ...next,
      live: true
    }
}

export function mergeHistory(
  history: LogHistory,
  direction: HistoryDirection,
  requests: HistoryRequest[],
  records: StreamedLogLine[],
  nextId: () => number
): LogHistory {
  const newer = direction === 'newer'
  const next = new Map(history[direction])
  const ends = new Map(history.ends)
  const page: LogLine[] = []
  for (const { source } of requests) {
    // Move unfinished files to the back so a large directory gets a fair turn.
    next.delete(source)
    const end = ends.get(source)
    const rows = records.filter((row) => row.source === source && (end === undefined || row.position.end <= end))
    if (!rows.length) {
      continue
    }

    const last = rows[rows.length - 1].position
    if (end === undefined) {
      ends.set(source, last.end)
    }

    const anchor = newer ? last : rows[0].position
    if (newer ? last.end !== end : anchor.start > 0) {
      next.set(source, {
        source,
        anchor,
        inclusive: false
      })
    }

    for (const row of rows) {
      page.push({
        ...row,
        id: nextId()
      })
    }
  }

  return {
    ...history,
    ...extendWindow(history, page, newer),
    [direction]: next,
    ends,
    loading: null,
    error: null
  }
}

// Keep just the current window and one boundary per source on each side.
function extendWindow(history: LogHistory, page: LogLine[], newer: boolean) {
  const lines = newer ? history.lines.concat(page) : page.concat(history.lines)
  const excess = lines.length - HISTORY_LIMIT
  if (excess <= 0) {
    return { lines }
  }

  const edge = newer ? 'older' : 'newer'
  const opposite = new Map(history[edge])
  const discarded = newer ? lines.splice(0, excess) : lines.splice(HISTORY_LIMIT).reverse()
  for (const { source, position } of discarded) {
    opposite.set(source, {
      source,
      anchor: position,
      inclusive: true
    })
  }

  return {
    lines,
    [edge]: opposite
  }
}
