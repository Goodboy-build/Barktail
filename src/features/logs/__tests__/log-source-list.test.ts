import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import { LogSourceList } from '../log-source-list'

function renderList(files: string[], selectedFiles?: string[], selectedOnly = false) {
  return renderToStaticMarkup(createElement(LogSourceList, {
    files,
    selectedFiles: selectedFiles ? new Set(selectedFiles) : null,
    selectedOnly,
    busy: false,
    onToggle: vi.fn(),
    onEmptySelection: vi.fn(),
  }))
}

test('opening a large file list mounts only the first window and reports the full list size', () => {
  const files = Array.from({ length: 1365 }, (_, index) => `server-${index}.log`)
  const html = renderList(files)
  const checkboxes = html.match(/role="checkbox"/g) ?? []

  expect(checkboxes.length).toBeGreaterThan(0)
  expect(checkboxes.length).toBeLessThan(20)
  expect(html).toContain('aria-setsize="1365"')
  expect(html).toContain('aria-posinset="1"')
  expect(html).toContain('server-0.log')
  expect(html).not.toContain('server-1364.log')
})

test('a filtered list uses file names for selection even for previously offscreen files', () => {
  const html = renderList(['server-1363.log', 'server-1364.log'], ['server-0.log', 'server-1363.log'])

  expect(html.match(/aria-checked="\w+"/g)).toEqual(['aria-checked="true"', 'aria-checked="false"'])
  expect(html).toContain('aria-setsize="2"')
  expect(html).toContain('aria-posinset="2"')
})

test('selected-only mode shows checked search matches in list order before virtualization', () => {
  const files = Array.from({ length: 100 }, (_, index) => `api-${index}.log`)
  const selected = ['api-99.log', 'worker.log', 'api-50.log']
  const html = renderList(files, selected, true)

  expect(html.match(/aria-checked="\w+"/g)).toEqual(['aria-checked="true"', 'aria-checked="true"'])
  expect(html).toContain('aria-setsize="2"')
  expect(html).toContain('api-50.log')
  expect(html.indexOf('api-99.log')).toBeGreaterThan(html.indexOf('api-50.log'))
  expect(html).not.toContain('worker.log')
  expect(html).not.toContain('api-0.log')
  expect(renderList(files, selected)).toContain('api-0.log')
})

test('selected-only mode distinguishes an unrestricted selection from no matching selections', () => {
  const files = ['api.log']
  expect(renderList(files, undefined, true)).toContain('api.log')
  const html = renderList(files, [], true)
  expect(html).toContain('role="status"')
  expect(html).toContain('No selected files to show')
  expect(html).not.toContain('role="checkbox"')
})

test('an empty search result announces that there are no matches', () => {
  const html = renderList([])
  expect(html).toContain('role="status"')
  expect(html).toContain('No matching files')
  expect(html).not.toContain('role="checkbox"')
})
