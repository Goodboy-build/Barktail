import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'

import type { LogEntry } from '../log-types'

import { createLogRowMatcher } from '../log-row-search'
import { createLogSearchPattern, LogSearchPattern } from '../log-search-text'
import { LogText } from '../log-text'
import { groupTraceEntries } from '../log-trace-groups'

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
  expect(rows.filter(createLogRowMatcher(pattern, { showSource: false }))).toEqual([rows[1]])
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

  const options = {
    showSource: false,
    summaryPaths: [['jsonPayload', 'requestId']]
  }

  for (const query of ['ERROR', '503', 'https://example.test/jobs?internal=true', '/jobs', 'request-[7]']) {
    expect(groups.filter(createLogRowMatcher(createLogSearchPattern(query)!, options))).toEqual(groups)
  }

  for (const query of ['requests', 'Hidden payload']) {
    expect(groups.filter(createLogRowMatcher(createLogSearchPattern(query)!, options))).toEqual([])
  }
})
