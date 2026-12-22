import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { TerminalDefaults } from '@/lib/bindings'

import { TerminalDefaultsDialog } from '../terminal-defaults-dialog'

function renderDialog(defaults: TerminalDefaults, error = '') {
  return renderToStaticMarkup(createElement(TerminalDefaultsDialog, {
    defaults,
    busy: false,
    error,
    onClose: vi.fn(),
    onSave: vi.fn()
  }))
}

test('opens with the saved filename display, follow, wrap, timeline, and Cloud range', () => {
  const html = renderDialog({
    sourceDisplay: 'icon',
    follow: false,
    wrapLines: true,
    showTimeline: true,
    cloudRange: 'fortnight'
  })

  const radios = html.match(/<input [^>]*type="radio"[^>]*>/g) ?? []
  const checkboxes = html.match(/<[^>]*role="checkbox"[^>]*>/g) ?? []
  expect(radios).toHaveLength(3)
  expect(radios.filter((radio) => radio.includes('checked'))).toEqual([expect.stringContaining('value="icon"')])
  expect(checkboxes.find((box) => box.includes('aria-label="Follow latest"'))).toContain('aria-checked="false"')
  expect(checkboxes.find((box) => box.includes('aria-label="Wrap lines"'))).toContain('aria-checked="true"')
  expect(checkboxes.find((box) => box.includes('aria-label="Show timeline"'))).toContain('aria-checked="true"')
  expect(html).toContain('<option value="fortnight" selected="">Last 14 days</option>')
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Save settings/)
})

test('announces a save error inside the dialog', () => {
  const html = renderDialog({
    sourceDisplay: 'hidden',
    follow: true,
    wrapLines: false,
    showTimeline: false,
    cloudRange: 'day'
  }, 'Could not save Barktail settings')

  expect(html).toContain('role="alert">Could not save Barktail settings')
})
