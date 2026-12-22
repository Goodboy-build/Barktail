import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { CloudLogSummary, SummaryFieldPath, SummaryFieldPreview } from '../cloud-logging'

import { createDropdownMenuHandle } from '@/components/ui/dropdown-menu'
import { createTooltipHandle } from '@/components/ui/tooltip'

import { formatLogFieldPath, previewSummaryFields } from '../cloud-logging'
import { LogRow } from '../log-row'

test('finds the same field across entries with different ordering and keeps numeric values exact', () => {
  const paths = [['payload', 'request.id'], ['items', 0, 'active'], ['status'], ['missing']]
  const first = '{"status":null,"items":[{"active":false}],"payload":{"request.id":18446744073709551616}}'
  const second = '{"items":[{"active":true}],"payload":{"extra":0,"request.id":2}}'

  expect(previewSummaryFields(first, paths).map(({ label, value, copyText }) => [label, value, copyText])).toEqual([
    ['payload["request.id"]', '18446744073709551616', '18446744073709551616'],
    ['items[0].active', 'false', 'false'],
    ['status', 'null', 'null']
  ])

  expect(previewSummaryFields(second, paths).map(({ value }) => value)).toEqual(['2', 'true'])
  expect(previewSummaryFields(second, paths).map(({ path }) => path)).toEqual([paths[0], paths[1]])
})

test('quotes digit-leading object keys and leaves array indexes unquoted', () => {
  expect(formatLogFieldPath(['2fa'])).toBe('["2fa"]')
  expect(formatLogFieldPath(['payload', '0'])).toBe('payload["0"]')
  expect(formatLogFieldPath(['payload', 0])).toBe('payload[0]')
  expect(formatLogFieldPath(['payload', '_$id0'])).toBe('payload._$id0')
  expect(formatLogFieldPath(['payload', 'a"b\\c'])).toBe('payload["a\\"b\\\\c"]')
})

test('uses the last duplicate key like the JSON inspector and bounds long previews', () => {
  const longValue = 'x'.repeat(1000)
  const text = `{"wrapper":{"code":1},"wrapper":{"code":2,"body":"${longValue}"}}`
  const [code, body] = previewSummaryFields(text, [['wrapper', 'code'], ['wrapper', 'body']])
  expect(code.value).toBe('2')
  expect(body.value).toMatch(/^x+…$/)
  expect(body.value.length).toBeLessThan(longValue.length)
  expect(previewSummaryFields('{"message":', [['message']])).toEqual([])
})

test('keeps surrogate pairs together in previews and copies the full decoded string', () => {
  const prefix = 'x'.repeat(158)
  const json = '"' + prefix + '\\ud83e\\udeb5\\ntext"'
  const splitJson = '"' + prefix + 'x\\ud83e\\udeb5\\ntext"'
  const [complete, split] = previewSummaryFields(
    '{"complete":' + json + ',"split":' + splitJson + '}',
    [['complete'], ['split']]
  )

  expect(complete).toMatchObject({
    value: prefix + '🪵…',
    copyText: prefix + '🪵\ntext',
    json
  })

  expect(split).toMatchObject({
    value: prefix + 'x…',
    copyText: prefix + 'x🪵\ntext',
    json: splitJson
  })
})

function renderLog(text: string, cloudEntry: CloudLogSummary, paths: SummaryFieldPath[] = [], traceChild = false) {
  return renderToStaticMarkup(createElement(LogRow, {
    line: {
      id: 1,
      source: 'app.log',
      text,
      cloudEntry
    },
    index: 0,
    offset: 0,
    measure: vi.fn(),
    sourceDisplay: 'hidden',
    sourceTooltip: createTooltipHandle<string>(),
    summaryMenu: createDropdownMenuHandle<SummaryFieldPreview>(),
    traceChild,
    summaryFields: {
      paths,
      onChange: vi.fn()
    },
    onOpenDetails: vi.fn(),
    onUpdateDetails: vi.fn(),
    onFilterValue: vi.fn()
  }))
}

test('shows value-only badges between the log level and the message', () => {
  const text = JSON.stringify({
    message: 'Request blocked',
    rejection: { reason: 'graphql:csrf-blocked' }
  })

  const html = renderLog(text, {
    message: 'Request blocked',
    severity: 'WARNING',
    timestamp: '2026-12-21T15:28:49.716Z'
  }, [['rejection', 'reason']])

  expect(html).toMatch(/<time .+<\/time> <span class="level-warning">WARNING <\/span><button [^>]*title="rejection.reason"[^>]*>graphql:csrf-blocked<\/button> Request blocked/)
  expect(html).toContain('aria-haspopup="menu"')
  expect(html).toContain('aria-label="Copy log line"')
})

test('shows the method badge, status, browser and URL after the selected values', () => {
  const html = renderLog('{"context":{"remoteIp":"192.0.2.1"},"request":{"attempt":0}}', {
    message: 'POST https://example.test/requests',
    severity: 'ERROR',
    timestamp: '2026-12-21T15:28:49.716Z',
    httpRequest: {
      method: 'POST',
      status: 403,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.3650.80',
      url: 'https://example.test/requests'
    }
  }, [['context', 'remoteIp'], ['request', 'attempt']])

  expect(html).toMatch(/<\/time> <span class="level-error">ERROR <\/span><button [^>]*title="context.remoteIp"[^>]*>192\.0\.2\.1<\/button> <button [^>]*title="request.attempt"[^>]*>0<\/button> <span class="log-badge [^"]+">POST<\/span> <span class="text-\(--warning\)">403<\/span> <span [^>]*data-slot="tooltip-trigger"[^>]*>Edge 143\.0\.3650\.80<\/span> <a class="log-link" href="https:\/\/example\.test\/requests"/)
  expect(html).not.toContain('POST https://example.test/requests')
})

test('keeps the HTTP badges and shows the payload message before a muted request link', () => {
  const url = 'https://example.test/requests'
  const html = renderLog('{"jsonPayload":{"message":"Request blocked"}}', {
    message: 'Request blocked',
    hasPayloadMessage: true,
    severity: 'WARNING',
    httpRequest: {
      method: 'POST',
      status: 403,
      userAgent: 'BarktailFixture/1.0',
      url
    }
  }, [], true)

  expect(html).toMatch(/<span class="log-badge [^"]+">POST<\/span> <span class="text-\(--warning\)">403<\/span> <span class="text-muted-foreground">BarktailFixture\/1\.0 <\/span>Request blocked<span class="text-muted-foreground[^"]*"> · <a class="log-link"/)
  expect(html).toContain('href="' + url + '"')
})

test('caps the user agent at 39 characters and enables its tooltip only when shortened', () => {
  const prefix = 'notifications-00294-p4z - Auth API SDK'
  const short = renderLog('{}', {
    message: '',
    httpRequest: { userAgent: prefix + '🪵' }
  })

  expect(short).toContain(prefix + '🪵')
  expect(short).not.toContain('data-slot="tooltip-trigger"')

  const long = renderLog('{}', {
    message: '',
    httpRequest: { userAgent: prefix + '🪵/1.0' }
  })

  expect(long).toContain(prefix + '…')
  expect(long).toContain('data-slot="tooltip-trigger"')
  expect(long).not.toContain('🪵/1.0')
})

test('keeps the full request URL visible and clickable in an expanded trace row', () => {
  const url = 'https://example.test/requests?format=json'
  const html = renderLog('{}', {
    message: '',
    httpRequest: { url }
  }, [], true)

  expect(html).toContain(`href="${url}"`)
  expect(html).toContain(`>${url}</a>`)
})
