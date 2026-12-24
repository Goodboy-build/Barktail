import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { CloudProjectDialogTarget } from '../cloud-project-dialog'

import { CloudProjectDialog } from '../cloud-project-dialog'

function renderDialog(target: CloudProjectDialogTarget) {
  return renderToStaticMarkup(createElement(CloudProjectDialog, {
    target,
    busy: false,
    error: '',
    onClose: vi.fn(),
    onSave: vi.fn()
  }))
}

test('makes the active CLI account the default when adding a project', () => {
  const html = renderDialog({ kind: 'connect' })

  expect(html).toContain('Project ID')
  expect(html).toContain('Google Cloud CLI account')
  expect(html).toContain('placeholder="Use active account"')
  expect(html).toContain('gcloud auth list')
})

test('prefills the saved account when editing a project', () => {
  const html = renderDialog({
    kind: 'account',
    projectId: 'sample-project',
    account: 'logs@example.com'
  })

  expect(html).toContain('Edit Google Cloud account')
  expect(html).toContain('sample-project')
  expect(html).toContain('value="logs@example.com"')
  expect(html).not.toContain('Cloud Logging filter')
})

test('asks for a name and Cloud Logging filter when adding a view', () => {
  const html = renderDialog({
    kind: 'view',
    projectId: 'sample-project',
    view: null
  })

  expect(html).toContain('Add log view')
  expect(html).toContain('View name')
  expect(html).toContain('Cloud Logging filter')
  expect(html).not.toContain('Google Cloud CLI account')
  expect(html).not.toMatch(/Options|Cloud log time range|Show timeline|Group by trace/)
})

test('shows the saved name and filter when editing a view', () => {
  const saved = renderDialog({
    kind: 'view',
    projectId: 'sample-project',
    view: {
      name: 'Errors',
      filter: 'severity >= ERROR',
      range: 'fortnight',
      showTimeline: true,
      groupByTrace: true
    }
  })

  expect(saved).toContain('Edit log view')
  expect(saved).toContain('value="Errors"')
  expect(saved).toContain('severity &gt;= ERROR')
  expect(saved).not.toMatch(/Options|Cloud log time range|Show timeline|Group by trace/)
})
