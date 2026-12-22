import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { CloudLogView } from '@/lib/bindings'

import { CloudProjectDialog } from '../cloud-project-dialog'

function renderViewDialog(view: CloudLogView | null) {
  return renderToStaticMarkup(createElement(CloudProjectDialog, {
    target: {
      kind: 'view',
      projectId: 'sample-project',
      view
    },
    busy: false,
    error: '',
    onClose: vi.fn(),
    onSave: vi.fn()
  }))
}

test('asks for a name and Cloud Logging filter when adding a view', () => {
  const html = renderViewDialog(null)

  expect(html).toContain('Add log view')
  expect(html).toContain('View name')
  expect(html).toContain('Cloud Logging filter')
  expect(html).not.toMatch(/Options|Cloud log time range|Show timeline|Group by trace/)
})

test('shows the saved name and filter when editing a view', () => {
  const saved = renderViewDialog({
    name: 'Errors',
    filter: 'severity >= ERROR',
    range: 'fortnight',
    showTimeline: true,
    groupByTrace: true
  })

  expect(saved).toContain('Edit log view')
  expect(saved).toContain('value="Errors"')
  expect(saved).toContain('severity &gt;= ERROR')
  expect(saved).not.toMatch(/Options|Cloud log time range|Show timeline|Group by trace/)
})
