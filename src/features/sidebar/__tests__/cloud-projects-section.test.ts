import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import { CloudProjectsSection } from '../cloud-projects-section'

test('an offline Cloud Logging project colors its cloud icon and keeps its views selectable', () => {
  const html = renderToStaticMarkup(createElement(CloudProjectsSection, {
    projects: [{
      projectId: 'sample-project',
      views: [{
        name: 'Application errors',
        filter: 'severity >= ERROR'
      }, {
        name: 'Security',
        filter: 'log_id("requests")'
      }],
      connection: {
        kind: 'offline',
        message: 'Sign in with gcloud auth login.'
      }
    }],
    selection: {
      projectId: 'sample-project',
      viewName: null,
      range: 'day'
    },
    busy: false,
    onSelect: vi.fn(),
    onSplit: vi.fn(),
    onAddView: vi.fn(),
    onEditView: vi.fn(),
    onRemoveView: vi.fn(),
    onRemoveProject: vi.fn()
  }))

  expect(html).toContain('aria-label="sample-project, Cloud Logging unavailable"')
  expect(html).toContain('text-(--error)')
  expect(html).not.toContain('status-dot')
  expect(html).toContain('aria-label="All logs for sample-project"')
  expect(html).toContain('Application errors')
  expect(html).toContain('aria-label="Actions for Application errors in sample-project"')
  expect(html.match(/class="sidebar-row"/g)).toHaveLength(3)
  expect(html.match(/\bsidebar-row-action\b/g)).toHaveLength(3)
  expect(html.match(/\bsidebar-row-button\b/g)).toHaveLength(3)
  expect(html.match(/\bsidebar-row-list\b/g)).toHaveLength(2)
  expect(html).toContain('class="sidebar-row-list pt-px pl-4" aria-label="Saved views for sample-project"')

  const projectRow = html.match(/<div class="sidebar-row" data-selected="">(.+?)<\/div>/)?.[1]
  const [selectionButton, actionButton] = projectRow?.match(/<button[^>]+>/g) ?? []
  expect(selectionButton).toContain('aria-current="true"')
  expect(selectionButton).toMatch(/\bw-full\b/)
  expect(actionButton).toContain('aria-label="Actions for sample-project"')
  expect(actionButton).toMatch(/\bsidebar-row-action\b/)
})
