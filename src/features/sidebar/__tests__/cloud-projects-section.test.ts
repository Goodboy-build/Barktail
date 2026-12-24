import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { CloudConnection } from '@/features/projects/cloud-projects'

import { CloudProjectsSection } from '../cloud-projects-section'

function renderSidebar(connection: CloudConnection, account?: string) {
  return renderToStaticMarkup(createElement(CloudProjectsSection, {
    projects: [{
      projectId: 'sample-project',
      account,
      views: [{
        name: 'Security',
        filter: 'log_id("requests")'
      }, {
        name: 'Application errors',
        filter: 'severity >= ERROR'
      }],
      connection
    }],
    selection: {
      projectId: 'sample-project',
      viewName: null,
      range: 'day'
    },
    busy: false,
    onSelect: vi.fn(),
    onSplit: vi.fn(),
    onEditAccount: vi.fn(),
    onAddView: vi.fn(),
    onEditView: vi.fn(),
    onRemoveView: vi.fn(),
    onRemoveProject: vi.fn()
  }))
}

test.each([
  ['checking', 'Checking Cloud Logging access'],
  ['connected', 'Online']
] as const)('announces the Cloud Logging connection when %s', (kind, status) => {
  const html = renderSidebar({ kind })

  expect(html).toContain(`aria-label="All logs for sample-project, ${status}"`)
})

test('lists saved Cloud views alphabetically', () => {
  const html = renderSidebar({ kind: 'connected' })

  expect(html.match(/title="(?:Application errors|Security)"/g)).toEqual([
    'title="Application errors"',
    'title="Security"'
  ])
})

test('announces the configured Cloud Logging account', () => {
  const html = renderSidebar({ kind: 'connected' }, 'logs@example.com')

  expect(html).toContain('aria-description="logs@example.com"')
})

test('announces which Cloud account needs to sign in again', () => {
  const html = renderSidebar({
    kind: 'offline',
    message: 'Sign in again.'
  }, 'logs@example.com')

  expect(html).toContain('aria-description="logs@example.com. Sign in again."')
})

test('an offline Cloud Logging project colors its cloud icon and keeps its views selectable', () => {
  const html = renderSidebar({
    kind: 'offline',
    message: 'Sign in with gcloud auth login.'
  })

  expect(html).toContain('text-(--error)')
  expect(html).not.toContain('status-dot')
  expect(html).toContain('aria-label="Actions for Application errors in sample-project"')
  expect(html.match(/class="sidebar-row"/g)).toHaveLength(3)
  expect(html.match(/\bsidebar-row-action\b/g)).toHaveLength(3)
  expect(html.match(/\bsidebar-row-list\b/g)).toHaveLength(2)
  expect(html).toContain('class="sidebar-row-list pt-px pl-4" aria-label="Saved views for sample-project"')

  const selectionButtons = html.match(/<button\b[^>]*\bsidebar-row-button\b[^>]*>/g) ?? []
  expect(selectionButtons).toHaveLength(3)
  for (const button of selectionButtons) {
    expect(button).not.toMatch(/\sdisabled(?:=|\s|>)/)
    expect(button).not.toContain('aria-disabled="true"')
  }

  const projectRow = html.match(/<div class="sidebar-row" data-selected="">(.+?)<\/div>/)?.[1]
  const [selectionButton, actionButton] = projectRow?.match(/<button[^>]+>/g) ?? []
  expect(selectionButton).toContain('aria-label="All logs for sample-project, Cloud Logging unavailable"')
  expect(selectionButton).toContain('aria-description="Sign in with gcloud auth login."')
  expect(selectionButton).toContain('aria-current="true"')
  expect(selectionButton).toMatch(/\bw-full\b/)
  expect(actionButton).toContain('aria-label="Actions for sample-project"')
  expect(actionButton).toMatch(/\bsidebar-row-action\b/)
})
