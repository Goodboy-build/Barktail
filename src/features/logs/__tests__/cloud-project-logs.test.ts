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
        cloudEntry: { message: 'Cached message' }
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
    sourceDisplay: 'icon'
  },
  busy: false,
  clearShortcutEnabled: true,
  summaryFields: { onChange: vi.fn() },
  onRefresh: vi.fn(),
  onChangeRange: vi.fn(),
  onChangeViewer: vi.fn(),
  onClear: vi.fn(),
  onLoadOlder: vi.fn(),
  onReturnToLive: vi.fn()
}

test('shows the time range before the worktree controls with cached Cloud logs offline', () => {
  const html = renderToStaticMarkup(createElement(CloudProjectLogs, logProps))

  expect(html).toContain('Showing cached logs')
  expect(html).toMatch(/aria-label="Cloud log time range, Last 7 days".*aria-label="Log controls"/)
  expect(html).toContain('data-source-display="icon"')
  for (const label of ['Log filenames', 'Follow latest', 'Wrap lines', 'Clear logs', 'Retry Cloud logs']) {
    expect(html).toContain(`aria-label="${label}"`)
  }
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
