import type { SummaryFieldPath } from './cloud-logging'
import type { LogTraceGroup, TraceRow } from './log-trace-groups'

import { previewSummaryFields } from './cloud-logging'
import { previewHttpUserAgent } from './http-user-agent'
import { logTimestampDisplay } from './log-row-summary'
import { plainLogText } from './log-text'
import { traceSources, traceSummary, traceSummaryFields } from './log-trace-groups'

interface LogRowSearchOptions {
  showSource: boolean
  showDate?: boolean
  summaryPaths?: SummaryFieldPath[]
}

interface LogRowMatch {
  row: TraceRow
  group?: LogTraceGroup
}

type GetRowText = (row: TraceRow) => readonly string[]

function cacheRowText(getRowText: GetRowText): GetRowText {
  const cached = new WeakMap<TraceRow, readonly string[]>()
  return (row) => {
    let text = cached.get(row)
    if (text === undefined) {
      text = getRowText(row)
      cached.set(row, text)
    }

    return text
  }
}

export function createLogRowSearchText({ showSource, showDate, summaryPaths }: LogRowSearchOptions) {
  function* searchableText(row: TraceRow) {
    const group = 'trace' in row
    const trace = group ? traceSummary(row.entries) : undefined
    const entry = group ? undefined : row.cloudEntry
    const summary = trace ?? entry

    if (showSource) {
      if (group) {
        yield* traceSources(row.entries)
      } else {
        yield row.source
      }
    }

    if (!summary) {
      if (!group) {
        yield plainLogText(row.text)
      }

      return
    }

    const request = summary.httpRequest
    if (request) {
      const { method, status, userAgent } = request
      yield method
      yield status?.toString()
      yield userAgent && previewHttpUserAgent(userAgent)
    }

    if (summary.message && (!request || entry?.hasPayloadMessage)) {
      yield plainLogText(summary.message)
    }

    yield request?.url && plainLogText(request.url)

    const timestamp = trace?.firstTimestamp ?? entry?.timestamp
    yield summary.severity
    yield timestamp && logTimestampDisplay(timestamp, group || showDate).label
    yield group ? row.trace : entry?.trace
    if (trace?.endTimestamp) {
      yield logTimestampDisplay(trace.endTimestamp, trace.showEndDate).label
    }

    if (group) {
      yield `· ${row.entries.length} events`
    }

    if (summaryPaths?.length) {
      const fields = group ? traceSummaryFields(row.entries, summaryPaths) : previewSummaryFields(row.text, summaryPaths)
      for (const { value } of fields) {
        yield value
      }
    }
  }

  return cacheRowText((row) => {
    const parts: string[] = []
    for (const text of searchableText(row)) {
      if (text !== undefined) {
        parts.push(text)
      }
    }

    return parts
  })
}

export function createLogRowSearch(pattern: RegExp, getRowText: GetRowText) {
  const matchedText = cacheRowText((row) => getRowText(row).filter((text) => text.search(pattern) >= 0))

  return (rows: readonly TraceRow[], expanded?: ReadonlySet<number>) => {
    const matches: LogRowMatch[] = []
    for (const row of rows) {
      const summary = matchedText(row)
      if (summary.length) {
        matches.push({ row })
      }

      if ('trace' in row) {
        // A collapsed group represents matches in text shared with its members.
        const shown = expanded?.has(row.id) ? undefined : new Set(summary)
        for (const entry of row.entries) {
          if (matchedText(entry).some((text) => !shown?.has(text))) {
            matches.push({
              row: entry,
              group: row
            })
          }
        }
      }
    }

    return matches
  }
}

export function nextLogRowMatch(matches: LogRowMatch[], rows: TraceRow[], current: number, top: number, direction: -1 | 1) {
  if (!matches.length) {
    return
  }

  let next = current + direction
  if (current < 0) {
    const positions = new Map(rows.map((row, index) => [row, index]))
    const start = matches.findIndex(({ row, group }) => {
      const position = positions.get(row) ?? (group && positions.get(group))
      return position !== undefined && position >= top
    })

    next = Math.max(0, start) + Math.min(direction, 0)
  }

  return matches[(next + matches.length) % matches.length]
}
