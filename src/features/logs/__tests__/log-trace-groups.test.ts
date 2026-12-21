import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { SummaryFieldPath, SummaryFieldPreview } from '../cloud-logging'
import type { LogEntry, LogSourceDisplay } from '../log-types'
import type { CloudLogSummary } from '@/lib/bindings'

import { createDropdownMenuHandle } from '@/components/ui/dropdown-menu'
import { createTooltipHandle } from '@/components/ui/tooltip'

import { expandTraceGroups, groupTraceEntries, traceSummaryFields } from '../log-trace-groups'
import { LogTraceRow } from '../log-trace-row'

const trace = 'projects/sample-project/traces/trace-a'

function entry(id: number, summary: Partial<CloudLogSummary> = {}, payload: object = {}): LogEntry {
  return {
    id,
    source: 'requests',
    text: JSON.stringify(payload),
    cloudEntry: {
      message: 'Request rejected',
      timestamp: `2026-12-21T14:41:39.${String(id).padStart(3, '0')}Z`,
      ...summary
    }
  }
}

function renderTraceGroup(entries: LogEntry[], sourceDisplay: LogSourceDisplay = 'text', paths: SummaryFieldPath[] = []) {
  return renderToStaticMarkup(createElement(LogTraceRow, {
    group: {
      id: 1,
      trace,
      entries
    },
    index: 0,
    offset: 0,
    expanded: false,
    measure: vi.fn(),
    sourceDisplay,
    sourceTooltip: createTooltipHandle<string>(),
    summaryMenu: createDropdownMenuHandle<SummaryFieldPreview>(),
    summaryFields: {
      paths,
      onChange: vi.fn()
    },
    onToggle: vi.fn()
  }))
}

test('folds consecutive trace entries independently and leaves interleaved rows in order', () => {
  const first = [entry(1, { trace }), entry(2, { trace })]
  const interleaved = entry(3, { trace: 'projects/another-project/traces/trace-a' })
  const second = [entry(4, { trace }), entry(5, { trace })]
  const untraced = [entry(6), entry(7)]
  const rows = groupTraceEntries([...first, interleaved, ...second, ...untraced])

  expect(rows).toEqual([
    {
      id: 1,
      trace,
      entries: first
    },
    interleaved,
    {
      id: 4,
      trace,
      entries: second
    },
    ...untraced
  ])

  const expanded = expandTraceGroups(rows, new Set([4]))
  expect(expanded.rows).toEqual([rows[0], interleaved, rows[2], ...second, ...untraced])
  expect(expanded.children).toEqual(new Set([4, 5]))

  const older = entry(8, {
    trace,
    timestamp: '2026-12-21T14:41:39.000Z'
  })

  expect(groupTraceEntries([older, ...first])[0]).toMatchObject({
    id: 1,
    entries: [older, ...first]
  })
})

test('resolves each summary field from its newest entry and retains exact JSON values', () => {
  const first = entry(1, { trace }, { statusDetails: 'from backend' })
  const second = entry(2, { trace }, {
    statusDetails: 'from policy',
    blocked: true
  })

  const last = entry(3, { trace }, {
    blocked: false,
    attempt: 0
  })

  last.text = '{"blocked":false,"attempt":0,"identifier":18446744073709551616}'

  const fields = traceSummaryFields([first, second, last], [
    ['statusDetails'], ['absent'], ['blocked'], ['attempt'], ['identifier']
  ])

  expect(fields.map(({ label, value, timestamp }) => [label, value, timestamp])).toEqual([
    ['statusDetails', 'from policy', second.cloudEntry?.timestamp],
    ['blocked', 'false', last.cloudEntry?.timestamp],
    ['attempt', '0', last.cloudEntry?.timestamp],
    ['identifier', '18446744073709551616', last.cloudEntry?.timestamp]
  ])
})

test('renders a trace badge, its timestamp range, and the newest request with a full URL', () => {
  const url = 'https://example.test/auth/introspect?fixture=1'
  const first = entry(1, {
    trace,
    timestamp: '2026-12-21T14:41:39.999999999Z',
    severity: 'ERROR',
    httpRequest: {
      method: 'GET',
      status: 401,
      url
    }
  }, { statusDetails: 'response_sent_by_backend' })

  const last = entry(2, {
    trace,
    timestamp: '2026-12-21T14:41:40.002Z',
    severity: 'INFO',
    httpRequest: { status: 200 }
  })

  const html = renderTraceGroup([first, last], 'text', [['statusDetails']])

  expect(html).toMatch(/aria-label="Trace group, 2 events" aria-expanded="false"/)
  expect(html).toContain(`aria-label="Trace ${trace}"`)
  expect(html).toContain('dateTime="2026-12-21T14:41:39.999Z" title="2026-12-21T14:41:39.999999999Z"')
  expect(html).toContain('title="2026-12-21T14:41:40.002Z"')
  expect(html).toMatch(/ERROR .*title="statusDetails · [^"]+"[^>]*>response_sent_by_backend<.*>GET<.*>401<.*<a /)
  expect(html).toContain(`href="${url}"`)
  expect(html).toContain(`>${url}</a>`)
})

test('shows just the first group timestamp for events in one second', () => {
  const html = renderTraceGroup([entry(1, { trace }), entry(2, { trace })])

  expect(html.match(/<time\b/g)).toHaveLength(1)
  expect(html).toContain('title="2026-12-21T14:41:39.001Z"')
})

test('uses one file icon for a single source and stacked files for distinct sources', () => {
  const first = entry(1, { trace })
  const second = entry(2, { trace })
  const third = {
    ...entry(3, { trace }),
    source: 'app'
  }

  const sameSource = renderTraceGroup([first, second], 'icon')
  expect(sameSource).toContain('aria-label="requests"')
  expect(sameSource).toContain('lucide-file-text')

  const mixedSources = renderTraceGroup([first, second, third], 'icon')
  expect(mixedSources).toContain('aria-label="2 log sources"')
  expect(mixedSources).toContain('lucide-files')

  const textSources = renderTraceGroup([first, second, third], 'text')
  expect(textSources).toContain('<span class="log-source" title="requests, app">requests, app</span>')

  const hiddenSources = renderTraceGroup([first, third], 'hidden')
  expect(hiddenSources).not.toContain('lucide-files')
  expect(hiddenSources).not.toContain('class="log-source"')
})
