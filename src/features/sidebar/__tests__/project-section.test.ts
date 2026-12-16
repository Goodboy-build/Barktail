import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { WorktreeDetails } from '../worktree-status'
import type { Repository } from '@/features/projects/project-types'

import { createTooltipHandle } from '@/components/ui/tooltip'

import { ProjectSection } from '../project-section'

function sidebar(overrides: Partial<Repository>) {
  const repository = {
    name: 'Demo',
    commonDir: 'ssh://build-box/srv/app/.git',
    sshUser: 'dev',
    initialRoot: null,
    worktrees: [],
    unavailable: null,
    ...overrides
  }

  return renderToStaticMarkup(createElement(ProjectSection, {
    repository,
    activity: {},
    placement: {
      recent: new Map(),
      clean: new Set<string>()
    },
    unreadable: !!repository.unavailable || !!repository.activityError,
    now: 0,
    tooltip: createTooltipHandle<WorktreeDetails>(),
    busy: false,
    onSelect: vi.fn(),
    onRename: vi.fn(),
    onPin: vi.fn(),
    onSplit: vi.fn(),
    onSettings: vi.fn(),
    onWorktreeSettings: vi.fn(),
    onRefresh: vi.fn(),
    onRemove: vi.fn()
  }))
}

test('an offline SSH project shows a focusable status dot and a Reconnect icon just before the menu', () => {
  const unavailable = 'SSH command failed with exit status 255'
  const html = sidebar({ unavailable })
  expect(html).toContain('aria-label="dev@build-box, Repository unavailable"')
  expect(html).toMatch(/<span[^>]*tabindex="0"[^>]*>/i)
  expect(html).not.toContain(unavailable)
  const buttons = html.match(/<button\b.*?<\/button>/g)
  expect(buttons?.[0]).toContain('aria-label="Reconnect"')
  expect(buttons?.[0]).toContain('<svg')
  expect(buttons?.[0]).not.toContain('>Reconnect<')
  expect(buttons?.[1]).toContain('aria-label="Project actions for Demo on dev@build-box"')
  expect(html).not.toContain('Refresh worktrees')
  expect(sidebar({ activityError: unavailable })).toContain('aria-label="Reconnect"')
})

test('the reconnect icon stays disabled while connecting', () => {
  const html = sidebar({
    unavailable: 'Offline',
    restoring: true
  })

  const button = html.match(/<button[^>]*aria-label="Connecting…"[^>]*>/)?.[0]
  expect(button).toContain('aria-disabled="true"')
  expect(html).not.toContain('>Connecting…<')
})

test('online SSH projects and offline local repositories have no Reconnect action', () => {
  expect(sidebar({})).not.toContain('Reconnect')
  const local = sidebar({
    commonDir: '/srv/app/.git',
    unavailable: 'Drive disconnected'
  })

  expect(local).toContain('Repository unavailable')
  expect(local).not.toContain('Reconnect')
})
