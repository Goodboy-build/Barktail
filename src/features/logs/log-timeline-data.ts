import type { LogEntry } from './log-types'

import { parseLogTimestamp } from './log-timestamp'

export const MIN_TIMELINE_SPAN = 10_000
const MIN_BUCKET_SPAN = 1_000
const timestampPrefix = /^\s*\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z| ?[+-]\d{2}:?\d{2})?)(?=\s|\]|$)/

interface TimelineEntry {
  time: number
  index?: number
}

export interface TimelineRange {
  start: number
  end: number
}

export interface TimelineBucket extends TimelineRange {
  count: number
  firstIndex?: number
}

export function timelineEntries(lines: readonly LogEntry[]): TimelineEntry[] {
  const entries: TimelineEntry[] = []
  for (const [index, line] of lines.entries()) {
    const timestamp = line.cloudEntry?.timestamp ?? timestampPrefix.exec(line.text.slice(0, 80))?.[1]
    const { milliseconds } = parseLogTimestamp(timestamp?.trim()
      .replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T')
      .replace(',', '.')
      .replace(/ (?=[+-]\d{2}:?\d{2}$)/, ''))

    const observed = Number.isFinite(milliseconds) ? milliseconds : line.observedAt
    if (observed !== undefined) {
      entries.push({
        time: observed,
        index
      })
    }
  }

  return entries.sort((a, b) => a.time - b.time)
}

export function timelineBounds(entries: TimelineEntry[]): TimelineRange | undefined {
  const first = entries[0]
  const last = entries.at(-1)
  if (first && last) {
    return {
      start: first.time,
      end: Math.max(last.time + 1, first.time + MIN_TIMELINE_SPAN)
    }
  }
}

export function clampTimelineRange(range: TimelineRange, bounds: TimelineRange): TimelineRange {
  const duration = Math.min(range.end - range.start, bounds.end - bounds.start)
  const start = Math.max(bounds.start, Math.min(range.start, bounds.end - duration))
  return {
    start,
    end: start + duration
  }
}

export function timelineBuckets(entries: TimelineEntry[], { start, end }: TimelineRange, limit: number, sampleRate = 1): TimelineBucket[] {
  const duration = end - start
  const count = Math.min(limit, Math.max(1, Math.floor(duration / MIN_BUCKET_SPAN)))
  const buckets = Array.from({ length: count }, (_, index): TimelineBucket => ({
    start: start + Math.ceil(duration * index / count),
    end: start + Math.ceil(duration * (index + 1) / count),
    count: 0
  }))

  for (const entry of entries) {
    if (entry.time < start) {
      continue
    }

    if (entry.time >= end) {
      break
    }

    const bucket = buckets[Math.floor((entry.time - start) * count / duration)]
    if (entry.index !== undefined) {
      bucket.firstIndex ??= entry.index
    }

    bucket.count++
  }

  if (sampleRate < 1) {
    for (const bucket of buckets) {
      bucket.count = Math.round(bucket.count / sampleRate)
    }
  }

  return buckets
}

export function timelineBucketInView(buckets: TimelineBucket[], viewedTime?: number | null) {
  if (viewedTime === null) {
    return
  }

  if (viewedTime !== undefined) {
    return buckets.find(({ start, end }) => start <= viewedTime && viewedTime < end)
  }

  let latest: TimelineBucket | undefined
  for (const bucket of buckets) {
    if (bucket.count > 0) {
      latest = bucket
    }
  }

  return latest
}
