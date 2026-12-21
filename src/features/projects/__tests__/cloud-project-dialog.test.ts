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
    defaults: {
      follow: true,
      wrapLines: true,
      showTimeline: false,
      sourceDisplay: 'text',
      cloudRange: 'week'
    },
    onClose: vi.fn(),
    onSave: vi.fn()
  }))
}

test('edits the saved Cloud range and starts new views at the Terminal default', () => {
  const saved = renderViewDialog({
    name: 'Errors',
    filter: 'severity >= ERROR',
    range: 'fortnight'
  })

  expect(saved).toContain('<option value="fortnight" selected="">Last 14 days</option>')
  expect(renderViewDialog(null)).toContain('<option value="week" selected="">Last 7 days</option>')
})
