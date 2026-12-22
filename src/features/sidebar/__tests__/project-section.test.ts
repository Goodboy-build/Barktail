import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { ActivityByRoot } from '../sidebar-types'
import type { WorktreeDetails } from '../worktree-status'
import type { Repository, WorktreeEntry } from '@/features/projects/project-types'

import { createTooltipHandle } from '@/components/ui/tooltip'

import { ProjectSection } from '../project-section'

const worktree: WorktreeEntry = {
  root: 'ssh://build-box/srv/lenders',
  branch: 'Lenders',
  head: null,
  bare: false,
  detached: false,
  locked: false,
  missing: false,
  prunable: false
}

function sidebar(overrides: Partial<Repository>, activity: ActivityByRoot = {}) {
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
    activity,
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

test.each([
  ['connecting', { restoring: true }, true],
  ['offline', { unavailable: 'Offline' }, true],
  ['after a failed activity check', { activityError: 'Offline' }, true],
  ['online', {}, false],
] as const)('shows SSH worktrees while %s', (_status, overrides, disabled) => {
  const html = sidebar({
    worktrees: [worktree],
    ...overrides
  })

  const buttons = html.match(/<button\b.*?<\/button>/g)
  const row = buttons?.find((button) => button.includes('>Lenders</span>'))
  const actions = buttons?.find((button) => button.includes('aria-label="Worktree actions for Lenders"'))
  expect(row).toBeDefined()
  expect(row).toContain('sidebar-row-button')
  expect(row).not.toContain('sidebar-row-meta')
  expect(html).toContain('class="sidebar-row-list pt-1"')
  expect(actions).toBeDefined()
  expect(row?.includes('aria-disabled="true"')).toBe(disabled)
  expect(actions?.includes(' disabled=""')).toBe(disabled)
})

test('worktrees display their elapsed age when activity is known', () => {
  const html = sidebar({ worktrees: [worktree] }, {
    [worktree.root]: {
      root: worktree.root,
      git: null,
      logsChangedAt: 0,
      createdAt: null
    }
  })

  expect(html).toMatch(/class="sidebar-row-meta[^>]*><span[^>]*>now<\/span>/)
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
