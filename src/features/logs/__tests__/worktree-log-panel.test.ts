import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { LogHistory } from '../log-history'
import type { Stream } from '../use-log-streams'

import { createStore } from '@/lib/store'

import { startHistory } from '../log-history'
import { LogViewer } from '../log-viewer'
import { WorktreeLogPanel } from '../worktree-log-panel'

vi.mock('../log-viewer', { spy: true })

function toolbar(history: LogHistory | null, follow: boolean, scrolledUp = false, showTimeline = false) {
  const stream: Stream = {
    worktree: {
      commonDir: '/demo/.git',
      root: '/demo',
      logDirectory: '/demo/logs',
      viewer: {
        follow,
        wrapLines: true,
        showTimeline,
        sourceDisplay: 'text',
        selectedFiles: null,
        disabledFiles: []
      }
    },
    ready: true,
    feed: createStore<ReturnType<Stream['feed']['getSnapshot']>>({
      status: {
        kind: 'watching',
        files: ['app.log'],
        warning: null
      },
      lines: [{
        id: 1,
        source: 'app.log',
        text: 'latest',
        position: {
          file: 'app.log',
          start: 0,
          end: 6,
          check: 0
        }
      }],
      history,
      scrolledUp,
      followRequest: 0,
      filter: {
        query: '',
        files: null
      },
      selection: null
    }),
    setFilter: vi.fn(),
    setScrolledUp: vi.fn(),
    loadHistory: vi.fn(),
    returnToLive: vi.fn(),
    filesByDirectory: new Map()
  }

  const html = renderToStaticMarkup(createElement(WorktreeLogPanel, {
    stream,
    busy: false,
    shortcutsEnabled: false,
    onChangeViewer: vi.fn(),
    onClear: vi.fn()
  }))

  return html.split('aria-label="Log controls"')[1]
}

function followButton(html: string) {
  return html.match(/<button[^>]*aria-label="Follow latest"[^>]*>/)?.[0]
}

test.each([true, false])('Follow latest stays enabled and displays the paused state with follow=%s', (follow) => {
  const history = startHistory(['app.log'], null, [])
  const live = {
    ...history,
    live: true
  }

  for (const html of [toolbar(null, follow, true), toolbar(history, follow), toolbar(live, follow, true)]) {
    expect(html).not.toContain('Back to live')
    expect(followButton(html)).toContain('aria-pressed="false"')
    expect(followButton(html)).not.toContain('aria-disabled="true"')
  }

  for (const html of [toolbar(null, follow), toolbar(live, follow)]) {
    expect(followButton(html)).toContain(`aria-pressed="${follow}"`)
  }
})

test('the viewport following prop matches the rendered Follow latest pressed state', () => {
  const history = startHistory(['app.log'], null, [])
  const live = {
    ...history,
    live: true
  }

  for (const page of [null, history, live]) {
    for (const follow of [true, false]) {
      for (const scrolledUp of [true, false]) {
        const button = followButton(toolbar(page, follow, scrolledUp))
        const expected = follow && !scrolledUp && page !== history
        expect(button).toContain(`aria-pressed="${expected}"`)
        expect(vi.mocked(LogViewer).mock.lastCall?.[0].following).toBe(expected)
      }
    }
  }
})

test('empty history shows a failed read once and offers a retry', () => {
  const history = startHistory(['app.log'], null, [])
  const failed = toolbar({
    ...history,
    error: 'Could not read app.log'
  }, true)

  expect(failed.match(/Could not read app\.log/g)).toHaveLength(1)
  expect(failed).toContain('Retry loading older logs')
  expect(toolbar({
    ...history,
    loading: 'older'
  }, true)).not.toContain('Retry loading older logs')
})

test('shows the timeline over worktree output only when the pane setting is enabled', () => {
  expect(toolbar(null, true)).not.toContain('aria-label="Log timeline"')
  const html = toolbar(null, true, false, true)
  expect(html).toMatch(/aria-label="Timeline"[^>]*aria-pressed="true"/)
  expect(html).toMatch(/aria-label="Log timeline".*aria-label="Log output"/)
})
