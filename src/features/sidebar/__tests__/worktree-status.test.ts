import { expect, test } from 'vitest'

import type { WorktreeEntry } from '@/features/projects/project-types'

import {
  ageTone,
  DAY_MS,
  gitLines,
  gitTone,
  groupWorktrees,
  HOUR_MS,
  isClean,
  isRecentlyActive,
  longAge,
  MINUTE_MS,
  placementOf,
  shortAge,
  worktreeDetails,
  worktreeTitle
} from '../worktree-status'

const entry: WorktreeEntry = {
  root: '/workspace/harbor-api',
  head: 'a1b2c3d4e5f6',
  branch: 'feat/request-tracing',
  detached: false,
  bare: false,
  locked: false,
  missing: false,
  prunable: false,
}

const clean = {
  staged: 0,
  unstaged: 0,
  untracked: 0,
  conflicted: 0,
  unpushed: 0,
  hasRemote: true
}

test('titles a worktree by its custom name, its branch without the first segment, or its folder', () => {
  expect(worktreeTitle(entry, {
    name: 'API tracing',
    pinned: false
  })).toBe('API tracing')

  expect(worktreeTitle(entry)).toBe('request-tracing')
  expect(worktreeTitle({
    ...entry,
    branch: 'main'
  })).toBe('main')

  expect(worktreeTitle({
    ...entry,
    branch: 'feat/'
  })).toBe('feat/')

  expect(worktreeTitle({
    ...entry,
    branch: null,
    detached: true
  })).toBe('harbor-api')
})

test('picks the most urgent Git tone', () => {
  expect(gitTone({
    ...clean,
    staged: 1,
    untracked: 1
  })).toBe('changes')

  expect(gitTone({
    ...clean,
    conflicted: 1
  })).toBe('changes')

  expect(gitTone({
    ...clean,
    staged: 2,
    unpushed: 1
  })).toBe('changes')

  expect(gitTone({
    ...clean,
    unpushed: 3
  })).toBe('unpushed')

  expect(gitTone(clean)).toBe('clean')
})

test('only counts a worktree as clean once its Git state is known', () => {
  expect(isClean({
    root: entry.root,
    git: clean,
    logsChangedAt: null,
    createdAt: null
  })).toBe(true)

  expect(isClean({
    root: entry.root,
    git: {
      ...clean,
      unpushed: 1
    },
    logsChangedAt: null,
    createdAt: null
  })).toBe(false)

  expect(isClean({
    root: entry.root,
    git: null,
    logsChangedAt: null,
    createdAt: null
  })).toBe(false)

  expect(isClean(undefined)).toBe(false)
})

test('describes each kind of change and says when everything is pushed', () => {
  const activity = {
    root: entry.root,
    git: {
      ...clean,
      staged: 1,
      unstaged: 2,
      untracked: 1,
      unpushed: 3
    },
    logsChangedAt: null,
    createdAt: null
  }

  expect(gitLines(entry, activity).map((line) => line.text)).toEqual([
    '1 file staged',
    '2 files changed, not staged',
    '1 new file or folder, not tracked',
    '3 commits not pushed',
  ])

  expect(gitLines(entry, {
    ...activity,
    git: clean
  })).toEqual([{
    tone: 'clean',
    text: 'Clean, everything pushed'
  }])
})

test('tells checking apart from an unreadable Git state', () => {
  expect(gitLines(entry, undefined)).toEqual([{ text: 'Checking Git…' }])
  expect(gitLines(entry, undefined, true)).toEqual([{ text: 'Git state unavailable' }])
  expect(gitLines({
    ...entry,
    missing: true
  }, undefined)).toEqual([])
})

test.each([
  [30_000, 'now', 'just now'],
  [MINUTE_MS, '1m', '1 minute ago'],
  [59 * MINUTE_MS, '59m', '59 minutes ago'],
  [HOUR_MS, '1h', '1 hour ago'],
  [5 * HOUR_MS, '5h', '5 hours ago'],
  [DAY_MS, '1d', '1 day ago'],
  [3 * DAY_MS + HOUR_MS, '3d', '3 days ago'],
])('formats a log age of %i ms as %s and %s', (elapsed, short, long) => {
  expect(shortAge(elapsed)).toBe(short)
  expect(longAge(elapsed)).toBe(long)
})

test('treats logs changed within a day as recently active', () => {
  const now = 10 * DAY_MS
  expect(isRecentlyActive(now, {
    root: entry.root,
    git: null,
    logsChangedAt: now - DAY_MS + 1,
    createdAt: null
  })).toBe(true)

  expect(isRecentlyActive(now, {
    root: entry.root,
    git: null,
    logsChangedAt: now - DAY_MS,
    createdAt: null
  })).toBe(false)

  expect(isRecentlyActive(now, {
    root: entry.root,
    git: null,
    logsChangedAt: null,
    createdAt: null
  })).toBe(false)
})

test('builds the row details from the Git state, log age and creation date', () => {
  const now = 10 * DAY_MS
  const details = worktreeDetails(entry, {
    root: entry.root,
    git: {
      ...clean,
      staged: 2
    },
    logsChangedAt: now - 4 * MINUTE_MS,
    createdAt: now - 4 * DAY_MS
  }, false, now)

  expect(details).toEqual({
    heading: 'feat/request-tracing',
    status: undefined,
    lines: [{
      tone: 'changes',
      text: '2 files staged'
    }],
    logLine: 'Logs changed 4 minutes ago',
    createdLine: 'Created 4 days ago',
    tone: 'changes',
    elapsed: 4 * MINUTE_MS,
  })

  expect(worktreeDetails({
    ...entry,
    branch: null,
    detached: true
  }, undefined, false, now).heading).toBe('Detached at a1b2c3d')
})

test('only says everything is pushed when there is a remote and a branch', () => {
  const activity = {
    root: entry.root,
    git: clean,
    logsChangedAt: null,
    createdAt: null
  }

  expect(gitLines({
    ...entry,
    detached: true,
    branch: null
  }, activity)).toEqual([{
    tone: 'clean',
    text: 'Clean'
  }])

  expect(gitLines(entry, {
    ...activity,
    git: {
      ...clean,
      hasRemote: false
    }
  })).toEqual([{
    tone: 'clean',
    text: 'Clean'
  }])
})

test('says when the Git state could not be read or may be out of date', () => {
  expect(gitLines(entry, {
    root: entry.root,
    git: null,
    logsChangedAt: null,
    createdAt: null
  })).toEqual([{ text: 'Could not read the Git state' }])

  expect(gitLines(entry, {
    root: entry.root,
    git: {
      ...clean,
      unpushed: 1
    },
    logsChangedAt: null,
    createdAt: null
  }, true)).toEqual([
    {
      tone: 'unpushed',
      text: '1 commit not pushed'
    },
    { text: 'May be out of date: Git could not be read just now' },
  ])
})

test('uses an unknown tone until the Git state is known', () => {
  expect(worktreeDetails(entry, undefined, false, 0).tone).toBe('unknown')
  expect(worktreeDetails(entry, {
    root: entry.root,
    git: null,
    logsChangedAt: null,
    createdAt: null
  }, false, 0).tone).toBe('unknown')
})

test('says when a worktree has no log files yet and leaves out an unknown creation date', () => {
  const details = worktreeDetails(entry, {
    root: entry.root,
    git: clean,
    logsChangedAt: null,
    createdAt: null
  }, false, 0)

  expect(details.logLine).toBe('No log files yet')
  expect(details.createdLine).toBeNull()
  expect(details.elapsed).toBeNull()
})

test.each([
  [HOUR_MS - 1, 'fresh'],
  [HOUR_MS, 'recent'],
  [DAY_MS - 1, 'recent'],
  [DAY_MS, 'old'],
])('colours a log age of %i ms as %s', (elapsed, tone) => {
  expect(ageTone(elapsed)).toBe(tone)
})

test('places recently active worktrees newest first and lists the clean ones', () => {
  const now = 10 * DAY_MS
  const placement = placementOf({
    '/w/old': {
      root: '/w/old',
      git: clean,
      logsChangedAt: now - 2 * DAY_MS,
      createdAt: null
    },
    '/w/new': {
      root: '/w/new',
      git: {
        ...clean,
        unstaged: 1
      },
      logsChangedAt: now - MINUTE_MS,
      createdAt: null
    },
    '/w/mid': {
      root: '/w/mid',
      git: null,
      logsChangedAt: now - HOUR_MS,
      createdAt: null
    },
    '/w/quiet': {
      root: '/w/quiet',
      git: clean,
      logsChangedAt: null,
      createdAt: null
    },
  }, now)

  expect([...placement.recent.keys()]).toEqual(['/w/new', '/w/mid'])
  expect([...placement.clean]).toEqual(['/w/old', '/w/quiet'])
})

test('groups pinned, recently active and other worktrees, keeping each in one group', () => {
  const at = (root: string) => ({
    ...entry,
    root
  })

  const worktrees = [at('/w/a'), at('/w/b'), at('/w/c'), at('/w/d')]
  const groups = groupWorktrees(
    worktrees,
    {
      '/w/a': {
        name: null,
        pinned: true
      }
    },
    {
      recent: new Map([['/w/c', 0], ['/w/a', 1], ['/w/b', 2]]),
      clean: new Set()
    }
  )

  expect(groups.pinned.map((w) => w.root)).toEqual(['/w/a'])
  expect(groups.recent.map((w) => w.root)).toEqual(['/w/c', '/w/b'])
  expect(groups.other.map((w) => w.root)).toEqual(['/w/d'])
})
