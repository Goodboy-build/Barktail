import type { SummaryFieldPath } from './cloud-logging'
import type { TraceRow } from './log-trace-groups'

import { previewSummaryFields } from './cloud-logging'
import { logTimestampDisplay, previewHttpUserAgent } from './log-row-summary'
import { plainLogText } from './log-text'
import { traceSummary, traceSummaryFields } from './log-trace-groups'

interface LogRowSearchOptions {
  showSource: boolean
  showDate?: boolean
  summaryPaths?: SummaryFieldPath[]
}

export function createLogRowMatcher(pattern: RegExp, { showSource, showDate, summaryPaths }: LogRowSearchOptions) {
  const matches = (text: string | undefined) => text !== undefined && text.search(pattern) >= 0
  const cached = new WeakMap<TraceRow, boolean>()

  function matchesRow(row: TraceRow): boolean {
    const group = 'trace' in row
    const trace = group ? traceSummary(row.entries) : undefined
    const entry = group ? undefined : row.cloudEntry
    const summary = trace ?? entry

    if (!group && (showSource && matches(row.source) || !entry && matches(plainLogText(row.text)))) {
      return true
    }

    if (!summary) {
      return false
    }

    const request = summary.httpRequest
    if (request) {
      const { method, status, userAgent, url } = request
      if (matches(method) || status !== undefined && matches(String(status))
        || userAgent && matches(previewHttpUserAgent(userAgent))
        || url && matches(plainLogText(url))) {
        return true
      }
    } else if (summary.message && matches(plainLogText(summary.message))) {
      return true
    }

    const timestamp = trace?.firstTimestamp ?? entry?.timestamp
    const end = trace?.endTimestamp
    if (matches(summary.severity)
      || timestamp && matches(logTimestampDisplay(timestamp, group || showDate).label)
      || end && matches(logTimestampDisplay(end, trace?.showEndDate).label)
      || group && matches(`· ${row.entries.length} events`)) {
      return true
    }

    if (!summaryPaths?.length) {
      return false
    }

    const fields = group ? traceSummaryFields(row.entries, summaryPaths) : previewSummaryFields(row.text, summaryPaths)
    return fields.some(({ value }) => matches(value))
  }

  return (row: TraceRow) => {
    const previous = cached.get(row)
    if (previous !== undefined) {
      return previous
    }

    const match = matchesRow(row)
    cached.set(row, match)
    return match
  }
}
