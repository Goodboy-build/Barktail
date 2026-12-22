import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import { CloudProjectLogs } from '../cloud-project-logs'

const logProps: Parameters<typeof CloudProjectLogs>[0] = {
  selection: {
    id: 1,
    pane: 'first',
    projectId: 'sample-project',
    viewName: 'Errors',
    range: 'week',
    older: null,
    snapshot: {
      id: 1,
      entries: [{
        id: 1,
        key: 'cached-entry',
        source: 'app',
        text: '{"textPayload":"Cached message"}',
        cloudEntry: {
          message: 'Cached message',
          timestamp: '2026-12-21T11:00:00Z'
        }
      }]
    },
    loading: false,
    error: '',
    mode: 'offline',
    streaming: false,
    cached: true
  },
  connection: {
    kind: 'offline',
    message: 'Sign in with gcloud auth login.'
  },
  viewer: {
    follow: true,
    wrapLines: false,
    showTimeline: false,
    sourceDisplay: 'icon'
  },
  busy: false,
  shortcutsEnabled: true,
  summaryFields: { onChange: vi.fn() },
  onRefreshLogs: vi.fn(),
  onRefreshTimeline: vi.fn(),
  onChangeViewer: vi.fn(),
  onClear: vi.fn(),
  onLoadInterval: vi.fn(),
  onLoadNewer: vi.fn(),
  onLoadOlder: vi.fn(),
  onReturnToLive: vi.fn(),
  onChangeValueFilter: vi.fn()
}

test('shows the time range before the worktree controls with cached Cloud logs offline', () => {
  const html = renderToStaticMarkup(createElement(CloudProjectLogs, logProps))

  expect(html).toContain('Showing cached logs')
  expect(html).toMatch(/aria-label="Cloud log time range, Last 7 days".*aria-label="Log controls"/)
  expect(html).toContain('data-source-display="icon"')
  for (const label of ['Log filenames', 'Follow latest', 'Wrap lines', 'Timeline', 'Clear logs', 'Retry Cloud logs']) {
    expect(html).toContain(`aria-label="${label}"`)
  }
})

test('exposes the trace grouping control when a saved view supports it offline', () => {
  const html = renderToStaticMarkup(createElement(CloudProjectLogs, {
    ...logProps,
    traceGrouping: {
      enabled: true,
      onToggle: vi.fn()
    }
  }))

  expect(html).toMatch(/aria-label="Group by trace"[^>]*aria-pressed="true"/)
  expect(html).toContain('Showing cached logs')
})

test('highlights the cached logs already in view without selecting an interval', () => {
  const start = Date.parse('2026-12-14T11:00:00Z')
  const viewedTime = Date.parse('2026-12-21T11:00:00Z')
  const viewedCount = new Intl.NumberFormat().format(20)
  const html = renderToStaticMarkup(createElement(CloudProjectLogs, {
    ...logProps,
    selection: {
      ...logProps.selection,
      timeline: {
        id: 2,
        cached: true,
        loading: false,
        counts: {
          interval: {
            start,
            end: Date.parse('2026-12-22T11:00:00Z')
          },
          timestamps: [start, viewedTime, viewedTime],
          sampleRate: 0.1
        }
      }
    },
    viewer: {
      ...logProps.viewer,
      showTimeline: true
    }
  }))

  expect(html).toMatch(/aria-label="Timeline"[^>]*aria-pressed="true"/)
  expect(html).toContain('aria-label="Log timeline"')
  const viewedBucket = html.match(new RegExp(`<button[^>]*aria-label="[^"]*Estimated ${viewedCount} entries\\. Load logs"[^>]*>`))?.[0]
  expect(viewedBucket).toContain('aria-current="true"')
  expect(viewedBucket).toContain('aria-pressed="false"')
  expect(html).toContain('Showing cached logs')
  expect(html).toContain('aria-label="Retry Cloud logs"')
  expect(html).toContain('aria-label="Follow latest"')
  expect(html).toContain('aria-label="Log output"')
  expect(html).not.toContain('Load older logs')
})

test('keeps the older logs action out of the initial render even when more entries are available', () => {
  const html = renderToStaticMarkup(createElement(CloudProjectLogs, {
    ...logProps,
    connection: { kind: 'connected' },
    selection: {
      ...logProps.selection,
      mode: 'tail',
      older: {
        timestamp: '2026-12-21T12:00:00Z',
        count: 1
      }
    }
  }))

  expect(html).toContain('aria-label="Log output"')
  expect(html).not.toContain('Load older logs')
})

test.each([
  ['Refresh', undefined],
  ['Retry', 'Could not load Cloud logs.']
] as const)('offers %s for the selected Cloud interval', (action, intervalError) => {
  const html = renderToStaticMarkup(createElement(CloudProjectLogs, {
    ...logProps,
    connection: { kind: 'connected' },
    selection: {
      ...logProps.selection,
      mode: 'timeline',
      cached: false,
      timeline: {
        id: 2,
        cached: false,
        counts: null,
        loading: false,
        intervalError,
        interval: {
          start: Date.parse('2026-12-21T11:00:00Z'),
          end: Date.parse('2026-12-21T12:00:00Z')
        }
      }
    },
    viewer: {
      ...logProps.viewer,
      showTimeline: true
    }
  }))

  expect(html).toContain(`aria-label="${action} Cloud interval logs"`)
})
