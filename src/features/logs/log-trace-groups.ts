import type { SummaryFieldPath, SummaryFieldPreview } from './cloud-logging'
import type { LogEntry } from './log-types'
import type { CloudHttpRequest, CloudLogSeverity } from '@/lib/bindings'

import { previewSummaryFields } from './cloud-logging'
import { parseLogTimestamp } from './log-timestamp'

const severities: readonly CloudLogSeverity[] = [
  'DEFAULT', 'DEBUG', 'INFO', 'NOTICE', 'WARNING', 'ERROR', 'CRITICAL', 'ALERT', 'EMERGENCY'
]

export interface LogTraceGroup {
  id: number
  trace: string
  entries: LogEntry[]
}

export type TraceRow = LogEntry | LogTraceGroup

export function logRowKey(row: TraceRow) {
  return 'trace' in row ? `trace-${row.id}` : row.id
}

export function traceSources(entries: LogEntry[]) {
  return [...new Set(entries.map(({ source }) => source))]
}

export function groupTraceEntries(lines: LogEntry[]): TraceRow[] {
  const rows: TraceRow[] = []
  for (let start = 0; start < lines.length;) {
    const first = lines[start]
    const trace = first.cloudEntry?.trace?.trim()
    let end = start + 1
    let id = first.id
    while (trace && lines[end]?.cloudEntry?.trace?.trim() === trace) {
      // Cloud pane IDs increase on arrival, including for entries loaded from older pages.
      id = Math.min(id, lines[end].id)
      end++
    }

    rows.push(trace && end - start > 1
      ? {
        id,
        trace,
        entries: lines.slice(start, end)
      }
      : first)

    start = end
  }

  return rows
}

export function expandTraceGroups(groups: TraceRow[], expanded: ReadonlySet<number>, searchGroup?: number) {
  const children = new Set<number>()
  const rows: TraceRow[] = []
  for (const row of groups) {
    rows.push(row)
    if ('trace' in row && (row.id === searchGroup || expanded.has(row.id))) {
      for (const line of row.entries) {
        children.add(line.id)
        rows.push(line)
      }
    }
  }

  return {
    rows,
    children
  }
}

export function traceSummary(entries: LogEntry[]) {
  let firstTimestamp: string | undefined
  let lastTimestamp: string | undefined
  let severity = -1
  let latestRequest: CloudHttpRequest | undefined
  let latestRequestWithUrl: CloudHttpRequest | undefined

  for (const { cloudEntry } of entries) {
    if (cloudEntry?.timestamp) {
      firstTimestamp ??= cloudEntry.timestamp
      lastTimestamp = cloudEntry.timestamp
    }

    if (cloudEntry?.severity) {
      severity = Math.max(severity, severities.indexOf(cloudEntry.severity))
    }

    if (cloudEntry?.httpRequest) {
      latestRequest = cloudEntry.httpRequest
      if (latestRequest.url) {
        latestRequestWithUrl = latestRequest
      }
    }
  }

  const firstTime = parseLogTimestamp(firstTimestamp).milliseconds
  const lastTime = parseLogTimestamp(lastTimestamp).milliseconds
  const sameSecond = firstTimestamp === lastTimestamp || Math.floor(firstTime / 1_000) === Math.floor(lastTime / 1_000)

  return {
    firstTimestamp,
    endTimestamp: sameSecond ? undefined : lastTimestamp,
    showEndDate: !sameSecond && new Date(firstTime).toDateString() !== new Date(lastTime).toDateString(),
    severity: severity < 0 ? undefined : severities[severity],
    httpRequest: latestRequestWithUrl ?? latestRequest,
    message: entries.at(-1)?.cloudEntry?.message
  }
}

export function traceSummaryFields(entries: LogEntry[], paths: SummaryFieldPath[]) {
  const keys = paths.map((path) => JSON.stringify(path))
  const missing = new Map(keys.map((key, index) => [key, paths[index]]))
  const fields = new Map<string, SummaryFieldPreview>()

  for (let index = entries.length - 1; index >= 0 && missing.size; index--) {
    const entry = entries[index]
    for (const field of previewSummaryFields(entry.text, [...missing.values()])) {
      fields.set(field.key, {
        ...field,
        timestamp: entry.cloudEntry?.timestamp
      })

      missing.delete(field.key)
    }
  }

  return keys.flatMap((key) => fields.get(key) ?? [])
}
