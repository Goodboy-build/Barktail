import { expect, test } from 'vitest'
import { worktreeTitle, type WorktreeEntry } from '../project-types'
import {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  gitLines,
  gitTone,
  isClean,
  isRecentlyActive,
  longAge,
  shortAge,
  worktreeDetails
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
const clean = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, unpushed: 0 }

test('titles a worktree by its custom name, its branch without the first segment, or its folder', () => {
  expect(worktreeTitle(entry, { name: 'API tracing', pinned: false })).toBe('API tracing')
  expect(worktreeTitle(entry)).toBe('request-tracing')
  expect(worktreeTitle({ ...entry, branch: 'main' })).toBe('main')
  expect(worktreeTitle({ ...entry, branch: 'feat/' })).toBe('feat/')
  expect(worktreeTitle({ ...entry, branch: null, detached: true })).toBe('harbor-api')
})

test('picks the most urgent Git tone', () => {
  expect(gitTone({ ...clean, staged: 1, untracked: 1 })).toBe('changes')
  expect(gitTone({ ...clean, conflicted: 1 })).toBe('changes')
  expect(gitTone({ ...clean, staged: 2, unpushed: 1 })).toBe('staged')
  expect(gitTone({ ...clean, unpushed: 3 })).toBe('unpushed')
  expect(gitTone(clean)).toBe('clean')
})

test('only counts a worktree as clean once its Git state is known', () => {
  expect(isClean({ root: entry.root, git: clean, logsChangedAt: null })).toBe(true)
  expect(isClean({ root: entry.root, git: { ...clean, unpushed: 1 }, logsChangedAt: null })).toBe(false)
  expect(isClean({ root: entry.root, git: null, logsChangedAt: null })).toBe(false)
  expect(isClean(undefined)).toBe(false)
})

test('describes each kind of change and says when everything is pushed', () => {
  const activity = { root: entry.root, git: { staged: 1, unstaged: 2, untracked: 1, conflicted: 0, unpushed: 3 }, logsChangedAt: null }
  expect(gitLines(entry, activity).map((line) => line.text)).toEqual([
    '1 file staged',
    '2 files changed, not staged',
    '1 new file, not tracked',
    '3 commits not pushed',
  ])
  expect(gitLines(entry, { ...activity, git: clean })).toEqual([{ tone: 'clean', text: 'Clean, everything pushed' }])
})

test('tells checking apart from an unreadable Git state', () => {
  expect(gitLines(entry, undefined)).toEqual([{ text: 'Checking Git…' }])
  expect(gitLines(entry, undefined, true)).toEqual([{ text: 'Git state unavailable' }])
  expect(gitLines({ ...entry, missing: true }, undefined)).toEqual([])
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
  expect(isRecentlyActive(now, { root: entry.root, git: null, logsChangedAt: now - DAY_MS + 1 })).toBe(true)
  expect(isRecentlyActive(now, { root: entry.root, git: null, logsChangedAt: now - DAY_MS })).toBe(false)
  expect(isRecentlyActive(now, { root: entry.root, git: null, logsChangedAt: null })).toBe(false)
})

test('builds the row details from the Git state and log age', () => {
  const now = 10 * DAY_MS
  const details = worktreeDetails(entry, { root: entry.root, git: { ...clean, staged: 2 }, logsChangedAt: now - 4 * MINUTE_MS }, false, now)
  expect(details).toEqual({
    heading: 'feat/request-tracing',
    status: undefined,
    lines: [{ tone: 'staged', text: '2 files staged' }],
    logLine: 'Logs changed 4 minutes ago',
    tone: 'staged',
    elapsed: 4 * MINUTE_MS,
  })
  expect(worktreeDetails({ ...entry, branch: null, detached: true }, undefined, false, now).heading).toBe('Detached at a1b2c3d')
})
