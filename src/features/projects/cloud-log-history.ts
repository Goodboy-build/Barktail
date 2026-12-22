import type { CloudLogPageRequest, CloudLogPageTarget } from './cloud-log-reads'
import type { CloudConnection, CloudProjectSelection } from './cloud-projects'
import type { HistoryDirection } from '@/features/logs/log-history'
import type { parseLogTimestamp } from '@/features/logs/log-timestamp'
import type { LogValueFilter } from '@/features/logs/log-value-filter'
import type { CachedCloudLogCursor, CachedCloudLogPage, CloudLogCursor, CloudLogInterval, CloudLogPage, CloudProjectLog } from '@/lib/bindings'

import { HISTORY_LIMIT } from '@/features/logs/log-history'
import { createLogValueMatcher } from '@/features/logs/log-value-filter'

const MAX_FILTERED_PAGE_READS = 5
const MAX_LOG_CHARACTERS = 8 * 1024 * 1024

export interface LogSnapshot {
  id: number
  entries: (CloudProjectLog & { id: number })[]
}

export interface CloudLogHistory {
  snapshot: LogSnapshot
  older: CloudLogCursor | null
  cachedOlder?: CachedCloudLogCursor | null
  // Keep the search interval for older pages after browsing outside the selected bar.
  context?: CloudLogInterval
}

export interface CloudNewerHistory {
  from: string
  cursor?: CloudLogCursor | null
  cachedCursor?: CachedCloudLogCursor | null
}

export type CloudLogMergeOrder = HistoryDirection | 'latest' | 'fill'
type LogTime = ReturnType<typeof parseLogTimestamp>
type CloudHistorySource = 'cloud' | 'cache'

type CloudHistoryRead = {
  target: CloudLogPageTarget
  source: CloudHistorySource
  // An undefined cursor can start at the interval or timestamp boundary.
  // A null cursor marks that source as exhausted for this interval and direction.
  cursor?: CloudLogCursor | null
  cachedCursor?: CachedCloudLogCursor | null
  cacheAnchor: CachedCloudLogCursor | null
  pagesRead: number
} & (
  | { direction: 'older', context?: CloudLogInterval }
  | { direction: 'newer', newerFrom: string }
)

export type CloudHistoryPage =
  | { source: 'cloud', page: CloudLogPage }
  | { source: 'cache', page: CachedCloudLogPage }

function precedingInterval({ history, timeline }: CloudProjectSelection): CloudLogInterval | undefined {
  const start = timeline?.bounds?.start
  const end = timeline?.interval?.start
  if (!history?.context && start !== undefined && end !== undefined && start < end) {
    return {
      start,
      end
    }
  }
}

function offlineSelection(selection: CloudProjectSelection, connection: CloudConnection | undefined) {
  return selection.mode === 'offline' || connection?.kind === 'offline'
}

function currentOlderLogSource(selection: CloudProjectSelection, offline: boolean): CloudHistorySource | undefined {
  const { history, snapshot } = selection
  if (!offline && (history ? history.older : selection.older)) {
    return 'cloud'
  }

  const cursor = history ? history.cachedOlder : selection.cachedOlder
  if (cursor || (offline && cursor === undefined && (history?.snapshot ?? snapshot)?.entries.length)) {
    return 'cache'
  }
}

export function cloudOlderLogSource(selection: CloudProjectSelection, connection: CloudConnection | undefined, includePreceding = true) {
  const offline = offlineSelection(selection, connection)
  const source = currentOlderLogSource(selection, offline)
  if (source || !includePreceding || !precedingInterval(selection)) {
    return source
  }

  return offline ? 'cache' : 'cloud'
}

export function cloudNewerLogSource(selection: CloudProjectSelection, connection: CloudConnection | undefined): CloudHistorySource | undefined {
  const newer = selection.timeline?.newer
  if (!newer) {
    return
  }

  const offline = offlineSelection(selection, connection)
  if (!offline && newer.cursor !== null) {
    return 'cloud'
  }

  if (newer.cachedCursor || (offline && newer.cachedCursor === undefined)) {
    return 'cache'
  }
}

function uncachedCursor(timestamp: string): CloudLogCursor {
  return {
    timestamp,
    count: 0
  }
}

function cachedTimestampCursor(timestamp?: string): CachedCloudLogCursor {
  return {
    timestamp: timestamp ?? null,
    key: null
  }
}

export function planCloudHistory(selection: CloudProjectSelection, connection: CloudConnection | undefined, direction: HistoryDirection): CloudHistoryRead | undefined {
  const { projectId, viewName, range, history, timeline } = selection
  const target = {
    projectId,
    viewName,
    range
  }

  if (direction === 'newer') {
    const source = cloudNewerLogSource(selection, connection)
    const newer = timeline?.newer
    if (!source || !newer) {
      return
    }

    const interval = timeline?.bounds
    return {
      target: {
        ...target,
        ...(interval && { interval })
      },
      direction,
      source,
      newerFrom: newer.from,
      cursor: newer.cursor === undefined ? uncachedCursor(newer.from) : newer.cursor,
      cachedCursor: newer.cachedCursor,
      cacheAnchor: cachedTimestampCursor(newer.from),
      pagesRead: 0
    }
  }

  const offline = offlineSelection(selection, connection)
  const source = currentOlderLogSource(selection, offline)
  const earlier = source ? undefined : precedingInterval(selection)
  if (!source && !earlier) {
    return
  }

  const paging = history ?? selection
  const context = earlier ?? history?.context
  const interval = context ?? timeline?.interval
  const first = earlier ? undefined : paging.snapshot?.entries[0]
  return {
    target: {
      ...target,
      ...(interval && { interval })
    },
    direction,
    source: source ?? (offline ? 'cache' : 'cloud'),
    context,
    cursor: earlier ? undefined : paging.older,
    cachedCursor: earlier ? undefined : paging.cachedOlder,
    cacheAnchor: first ? cachedTimestampCursor(first.cloudEntry.timestamp) : null,
    pagesRead: 0
  }
}

export function cloudHistoryPageRequest(read: CloudHistoryRead): CloudLogPageRequest<CloudLogCursor> {
  return {
    ...read.target,
    ...(read.direction === 'newer'
      ? { after: read.cursor ?? uncachedCursor(read.newerFrom) }
      : { before: read.cursor ?? null })
  }
}

export function cachedHistoryPageRequest(read: CloudHistoryRead): CloudLogPageRequest<CachedCloudLogCursor> {
  const cursor = read.cachedCursor ?? read.cacheAnchor
  return {
    ...read.target,
    ...(read.direction === 'newer' ? { after: cursor } : { before: cursor })
  }
}

export function advanceCloudHistory(read: CloudHistoryRead, { source, page }: CloudHistoryPage): CloudHistoryRead {
  const newer = read.direction === 'newer'
  let cursor = read.cursor
  let cachedCursor: CachedCloudLogCursor | null | undefined
  if (source === 'cache') {
    cachedCursor = newer ? page.newer ?? null : page.older
  } else {
    const next = newer ? page.newer ?? null : page.older
    // A non-advancing Cloud cursor would keep retrying the same page.
    cursor = next && cursor && next.timestamp === cursor.timestamp && next.count <= cursor.count ? null : next
  }

  const edge = newer ? page.entries.at(-1) : page.entries[0]
  return {
    ...read,
    source,
    cursor,
    cachedCursor,
    cacheAnchor: edge ? cachedTimestampCursor(edge.cloudEntry.timestamp) : read.cacheAnchor,
    pagesRead: read.pagesRead + 1
  }
}

export function compareLogTimes(first: LogTime, second: LogTime) {
  return (first.milliseconds || 0) - (second.milliseconds || 0) || first.subMillisecondNanos - second.subMillisecondNanos
}

export function mergeCloudLogEntries(
  selection: CloudProjectSelection,
  incoming: (CloudProjectLog & { id?: number })[],
  order: CloudLogMergeOrder,
  logTime: (entry: CloudProjectLog) => LogTime,
  previousRowId: number,
  clearedKeys?: ReadonlySet<string>
): { snapshot: LogSnapshot, lastRowId: number } {
  const snapshot = order === 'latest' ? selection.snapshot : selection.history?.snapshot ?? selection.snapshot
  const previous = snapshot?.entries ?? []
  let lastRowId = previousRowId
  const keys = new Set(previous.map((entry) => entry.key))
  const additions = incoming.flatMap((entry) => {
    if (keys.has(entry.key) || clearedKeys?.has(entry.key) || entry.text.length > MAX_LOG_CHARACTERS) {
      return []
    }

    keys.add(entry.key)
    return [{
      ...entry,
      id: entry.id ?? ++lastRowId
    }]
  })

  if (!additions.length && snapshot) {
    return {
      snapshot,
      lastRowId
    }
  }

  // Older pages can include entries with the same timestamp as the first visible row.
  const entries = order === 'older' || order === 'fill' ? [...additions, ...previous] : [...previous, ...additions]
  entries.sort((a, b) => compareLogTimes(logTime(a), logTime(b)))

  let count = 0
  let characters = 0
  // Filling the viewport must keep the clicked interval when history reaches the memory limit.
  const keepOldest = order === 'older'
  while (count < entries.length && count < HISTORY_LIMIT) {
    const index = keepOldest ? count : entries.length - 1 - count
    characters += entries[index].text.length
    if (characters > MAX_LOG_CHARACTERS) {
      break
    }

    count++
  }

  const retained = keepOldest ? entries.slice(0, count) : entries.slice(entries.length - count)
  if (snapshot && retained.length === previous.length && retained.every((entry, index) => entry === previous[index])) {
    return {
      snapshot,
      lastRowId
    }
  }

  return {
    snapshot: {
      id: selection.id,
      entries: retained
    },
    lastRowId
  }
}

export function resumeOlderFromWindow(history: CloudLogHistory, previous: LogSnapshot | null | undefined, context: CloudLogInterval) {
  const previousFirst = previous?.entries[0]
  const firstTime = history.snapshot.entries[0]?.cloudEntry.timestamp
  if (firstTime && previousFirst && !history.snapshot.entries.includes(previousFirst)) {
    // Include the boundary timestamp again so changing direction can recover evicted peers.
    return {
      ...history,
      older: uncachedCursor(firstTime),
      cachedOlder: undefined,
      context
    }
  }

  return history
}

function hasNewVisibleRows(snapshot: LogSnapshot, visible: LogSnapshot | null, filter?: LogValueFilter) {
  if (snapshot === visible || !snapshot.entries.length) {
    return false
  }

  if (!filter) {
    return true
  }

  const match = createLogValueMatcher(filter)
  const previousRows = new Set(visible?.entries)
  return snapshot.entries.some((entry) => !previousRows.has(entry) && match(entry))
}

export function applyCloudHistoryPage(
  current: CloudProjectSelection,
  snapshot: LogSnapshot,
  read: CloudHistoryRead,
  entries: CloudProjectLog[],
  fill: boolean
): CloudProjectSelection {
  const visible = current.history?.snapshot ?? current.snapshot
  const next = read.source === 'cache' ? read.cachedCursor : read.cursor
  // A filtered or overlapping page may advance the cursor without revealing a row.
  let loading = !hasNewVisibleRows(snapshot, visible, current.valueFilter) && Boolean(next)
    && (!fill || snapshot === visible)
    && (!(current.valueFilter || fill) || read.pagesRead < MAX_FILTERED_PAGE_READS)

  const pagingNewer = read.direction === 'newer'
  const previousPaging = current.history ?? current
  let history: CloudLogHistory = {
    snapshot,
    older: pagingNewer ? previousPaging.older : read.cursor ?? null,
    cachedOlder: pagingNewer ? previousPaging.cachedOlder : read.cachedCursor,
    context: pagingNewer ? current.history?.context : read.context
  }

  let newer = current.timeline?.newer
  const bounds = current.timeline?.bounds
  if (pagingNewer && bounds) {
    history = resumeOlderFromWindow(history, visible, bounds)
    newer = {
      from: read.cacheAnchor?.timestamp ?? read.newerFrom,
      cursor: read.cursor,
      cachedCursor: read.cachedCursor
    }
  } else if (bounds) {
    const previousLast = visible?.entries.at(-1)
    const lastTime = snapshot.entries.at(-1)?.cloudEntry.timestamp
    if (lastTime && previousLast && !snapshot.entries.includes(previousLast)) {
      // The next downward page starts at the retained edge when this prepend evicts newer rows.
      newer = { from: lastTime }
    }
  }

  // Preserve a cursor pointing into the retained window if underfill
  // reaches the history size limit and leaves some of the page outside it.
  if (fill && bounds && entries.length) {
    const first = snapshot.entries[0]
    const retained = new Set(snapshot.entries.map(({ key }) => key))
    if (first?.cloudEntry.timestamp && entries.some(({ key }) => !retained.has(key))) {
      history = {
        ...history,
        older: uncachedCursor(first.cloudEntry.timestamp),
        cachedOlder: undefined,
        context: bounds
      }

      loading = false
    }
  }

  return {
    ...current,
    loadingOlder: !pagingNewer && loading,
    loadingNewer: pagingNewer && loading,
    history,
    timeline: current.timeline && {
      ...current.timeline,
      newer
    }
  }
}
