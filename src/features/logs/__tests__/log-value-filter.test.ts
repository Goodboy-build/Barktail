import { expect, test } from 'vitest'

import type { LogEntry } from '../log-types'

import { previewSummaryFields } from '../cloud-logging'
import { createLogValueMatcher } from '../log-value-filter'

function entries(...lines: string[]): LogEntry[] {
  return lines.map((text, id) => ({
    id,
    source: 'app.log',
    text
  }))
}

test('shows or hides the exact typed value at the selected field path', () => {
  const lines = entries(
    '{"payload":{"request.id":[null]}}',
    '{"payload":{"request.id":["null"]}}',
    '{"payload":{"request.id":{"0":null}}}',
    '{"payload":{"request":{"id":[null]}}}',
    '{"payload":{"request.id":[null],"request.id":[false]}}',
    'No structured entry',
  )

  const field = previewSummaryFields(lines[0].text, [['payload', 'request.id', 0]])[0]
  const show = createLogValueMatcher({
    ...field,
    mode: 'show'
  })

  const hide = createLogValueMatcher({
    ...field,
    mode: 'hide'
  })

  expect(lines.filter(show)).toEqual(lines.slice(0, 1))
  expect(lines.filter(hide)).toEqual(lines.slice(1))
})

test('matches composite values across formatting and key order while preserving number precision', () => {
  const lines = entries(
    '{"value":{"n":18446744073709551616,"items":[1,"\\u0061"]}}',
    '{"value":{"items":[1.00e+0, "a"],"n":18446744073709551616}}',
    '{"value":{"n":18446744073709551617,"items":[1,"a"]}}',
    '{"value":{"n":18446744073709551616,"items":["a",1]}}',
  )

  const matches = createLogValueMatcher({
    mode: 'show',
    path: ['value'],
    json: '{"n":18446744073709551616,"items":[1,"a"]}'
  })

  expect(lines.filter(matches)).toEqual(lines.slice(0, 2))
})

test('keeps filtering when a worktree line exceeds JSON recursion limits', () => {
  const depth = 8000
  const nested = '['.repeat(depth) + '1' + ']'.repeat(depth)
  const lines = entries(
    '{"code":' + nested + '}',
    '{"code":200}',
    '{"code":503}',
  )

  const field = {
    path: ['code'],
    json: '200'
  }

  const show = createLogValueMatcher({
    ...field,
    mode: 'show'
  })

  const hide = createLogValueMatcher({
    ...field,
    mode: 'hide'
  })

  expect(lines.filter(show)).toEqual([lines[1]])
  expect(lines.filter(hide)).toEqual([lines[0], lines[2]])
})

test('uses the full value from a summary badge even when two previews look the same', () => {
  const prefix = 'x'.repeat(160)
  const lines = entries(
    JSON.stringify({ value: prefix + '\nfirst' }),
    JSON.stringify({ value: prefix + '\nsecond' }),
  )

  const [first, second] = lines.map((line) => previewSummaryFields(line.text, [['value']])[0])
  const show = createLogValueMatcher({
    ...first,
    mode: 'show'
  })

  expect(first.value).toBe(second.value)
  expect(lines.filter(show)).toEqual([lines[0]])
})
