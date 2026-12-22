import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { LogEntry } from '../log-types'

import { createLogRowSearch, createLogRowSearchText, nextLogRowMatch } from '../log-row-search'
import { LogTraceBadge } from '../log-row-summary'
import { createLogSearchPattern, LogSearchPattern } from '../log-search-text'
import { LogText } from '../log-text'
import { expandTraceGroups, groupTraceEntries, logRowKey } from '../log-trace-groups'

test('finds literal text across ANSI runs in loaded rows', () => {
  const rows = [
    {
      id: 1,
      source: 'app.log',
      text: 'WARN item not loaded'
    },
    {
      id: 2,
      source: 'app.log',
      text: 'ERROR Item\x1b[31m[0]\x1b[0m not loaded'
    }
  ]

  const pattern = createLogSearchPattern('item[0]')!
  const search = createLogRowSearch(pattern, createLogRowSearchText({ showSource: false }))
  expect(search(rows)).toEqual([{ row: rows[1] }])
  expect(createLogSearchPattern('')).toBeUndefined()
})

test('highlights a match across the log level and a clickable URL', () => {
  const html = renderToStaticMarkup(createElement(LogSearchPattern, { value: createLogSearchPattern('or https://example.test/api') },
    createElement(LogText, {
      text: 'ERROR https://example.test/api',
      highlightLevel: true
    }),
  ))

  expect(html).toContain('<span class="level-error"><mark class="log-search-match">OR</mark></span>')
  expect(html).toMatch(/<a [^>]*href="https:\/\/example\.test\/api"[^>]*><mark class="log-search-match">https:\/\/example\.test\/api<\/mark><\/a>/)
})

test('highlights repeated matches in a long log message', () => {
  const count = 70_000
  const html = renderToStaticMarkup(createElement(LogSearchPattern, { value: createLogSearchPattern('a') },
    createElement(LogText, { text: 'ab'.repeat(count) }),
  ))

  expect(html.match(/<mark class="log-search-match">a<\/mark>b/g)).toHaveLength(count)
})

test('finds the full HTTP URL and summary values in trace groups', () => {
  const first: LogEntry = {
    id: 1,
    source: 'requests',
    text: '{"jsonPayload":{"requestId":"request-[7]"}}',
    cloudEntry: {
      message: 'Hidden payload',
      trace: 'example',
      severity: 'ERROR',
      httpRequest: {
        method: 'GET',
        status: 503,
        url: 'https://example.test/jobs?internal=true'
      }
    }
  }

  const groups = groupTraceEntries([first, {
    ...first,
    id: 2
  }])

  const getRowText = createLogRowSearchText({
    showSource: false,
    summaryPaths: [['jsonPayload', 'requestId']]
  })

  for (const query of ['ERROR', '503', 'https://example.test/jobs?internal=true', '/jobs', 'request-[7]']) {
    expect(createLogRowSearch(createLogSearchPattern(query)!, getRowText)(groups)).toEqual([{ row: groups[0] }])
  }

  for (const query of ['requests', 'Hidden payload']) {
    expect(createLogRowSearch(createLogSearchPattern(query)!, getRowText)(groups)).toEqual([])
  }
})

test('finds the message and HTTP details shown on entries with a payload message', () => {
  const row: LogEntry = {
    id: 1,
    source: 'requests',
    text: '{"jsonPayload":{"message":"Request blocked"}}',
    cloudEntry: {
      message: 'Request blocked',
      hasPayloadMessage: true,
      httpRequest: {
        method: 'POST',
        status: 403,
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Version/26.1.1 Safari/605.1.15',
        url: 'https://example.test/requests'
      }
    }
  }

  const getRowText = createLogRowSearchText({ showSource: false })
  for (const query of ['POST', '403', 'Safari 26.1.1', 'Request blocked', 'https://example.test/requests']) {
    expect(createLogRowSearch(createLogSearchPattern(query)!, getRowText)([row])).toEqual([{ row }])
  }
})

const trace = 'projects/sample-project/traces/trace-a'

function traceEntry(id: number, message: string, group = trace, source = 'requests'): LogEntry {
  return {
    id,
    source,
    text: JSON.stringify({ textPayload: message }),
    cloudEntry: {
      message,
      trace: group
    }
  }
}

test('prepares structured search text lazily and reuses it across queries', () => {
  const readText = vi.fn(() => '{"jsonPayload":{"requestId":"Request-[7]"}}')
  const row: LogEntry = {
    ...traceEntry(1, 'Finished'),
    get text() {
      return readText()
    }
  }

  const getRowText = createLogRowSearchText({
    showSource: false,
    summaryPaths: [['jsonPayload', 'requestId']]
  })

  const firstSearch = createLogRowSearch(createLogSearchPattern('request-')!, getRowText)
  expect(readText).not.toHaveBeenCalled()
  expect(firstSearch([row])[0]?.row).toBe(row)

  const refinedSearch = createLogRowSearch(createLogSearchPattern('request-[7]')!, getRowText)
  const missingSearch = createLogRowSearch(createLogSearchPattern('request-[8]')!, getRowText)
  expect(refinedSearch([row])[0]?.row).toBe(row)
  expect(missingSearch([row])).toEqual([])
  expect(readText).toHaveBeenCalledTimes(1)
})

test('rechecks only appended and replaced rows for a stable query', () => {
  const first = traceEntry(1, 'First line')
  const second = traceEntry(2, 'Match old')
  const latest = traceEntry(3, 'Match new')
  const replacement = traceEntry(1, 'Match replacement')
  const getRowText = vi.fn(createLogRowSearchText({ showSource: false }))
  const search = createLogRowSearch(createLogSearchPattern('match')!, getRowText)

  expect(search([first, second])).toEqual([{ row: second }])
  expect(search([first, second, latest])).toEqual([{ row: second }, { row: latest }])
  expect(search([replacement, latest])).toEqual([{ row: replacement }, { row: latest }])
  expect(getRowText.mock.calls).toEqual([[first], [second], [latest], [replacement]])
})

test('finds and highlights a trace ID and finds sources shown in a grouped filename column', () => {
  const first = traceEntry(1, 'First log')
  const second = traceEntry(2, 'Last log', trace, 'audit')
  const groups = groupTraceEntries([first, second])
  const pattern = createLogSearchPattern('TRACES/TRACE-A')!
  const getRowText = createLogRowSearchText({ showSource: true })
  const search = createLogRowSearch(pattern, getRowText)
  expect(search([first])).toEqual([{ row: first }])
  expect(search(groups)).toEqual([{ row: groups[0] }])

  const html = renderToStaticMarkup(createElement(LogSearchPattern, { value: pattern }, createElement(LogTraceBadge, { trace })))
  expect(html).toContain(`aria-label="Trace ${trace}"`)
  expect(html).toContain('<mark class="log-search-match">traces/trace-a</mark>')

  const filename = createLogSearchPattern('audit')!
  const getTextWithoutSource = createLogRowSearchText({ showSource: false })
  expect(createLogRowSearch(filename, getRowText)(groups)).toEqual([{ row: groups[0] }])
  expect(createLogRowSearch(filename, getTextWithoutSource)(groups)).toEqual([])
})

test('keeps unique member matches and counts shared text once while a trace is collapsed', () => {
  const first = traceEntry(1, 'Cache lookup failed')
  const second = traceEntry(2, 'Request failed')
  const groups = groupTraceEntries([first, second])
  const getRowText = vi.fn(createLogRowSearchText({ showSource: false }))
  const search = createLogRowSearch(createLogSearchPattern('failed')!, getRowText)
  expect(search(groups).map(({ row }) => logRowKey(row))).toEqual(['trace-1', 1])
  expect(search(groups, new Set([1])).map(({ row }) => logRowKey(row))).toEqual(['trace-1', 1, 2])
  expect(getRowText).toHaveBeenCalledTimes(3)
})

test('navigates collapsed trace members in order and keeps manual expansions when search clears', () => {
  const first = traceEntry(1, 'needle one')
  const second = traceEntry(2, 'needle two')
  const traceTail = traceEntry(3, 'Trace finished')
  const manual = [traceEntry(4, 'Something else', 'trace-b'), traceEntry(5, 'Finished', 'trace-b')]
  const regular = traceEntry(6, 'needle three', 'trace-c')
  const groups = groupTraceEntries([first, second, traceTail, ...manual, regular])
  const manuallyExpanded = new Set([4])
  const getRowText = createLogRowSearchText({ showSource: false })
  const searchRows = createLogRowSearch(createLogSearchPattern('needle')!, getRowText)
  const matches = searchRows(groups, manuallyExpanded)
  const collapsed = expandTraceGroups(groups, manuallyExpanded).rows
  const next = nextLogRowMatch(matches, collapsed, -1, 0, 1)
  expect(next).toEqual({
    row: first,
    group: groups[0]
  })

  const { rows } = expandTraceGroups(groups, manuallyExpanded, next?.group?.id)
  expect(rows).toEqual([groups[0], first, second, traceTail, groups[1], ...manual, regular])
  expect(nextLogRowMatch(matches, rows, 0, 1, 1)?.row).toBe(second)
  expect(nextLogRowMatch(matches, rows, 1, 2, -1)?.row).toBe(first)
  expect(nextLogRowMatch(matches, rows, 2, 7, 1)?.row).toBe(first)
  expect(nextLogRowMatch(matches, rows, -1, 2, 1)?.row).toBe(second)
  expect(searchRows(groups, manuallyExpanded)).toEqual(matches)
  expect(expandTraceGroups(groups, manuallyExpanded).rows).toEqual([groups[0], groups[1], ...manual, regular])
})
