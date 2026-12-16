import { beforeEach, expect, test, vi } from 'vitest'

import type { Repository } from '@/features/projects/project-types'

import { createActivityLookup } from '../use-worktree-activity'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const remote: Repository = {
  name: 'Demo',
  commonDir: 'ssh://build-box/srv/app/.git',
  sshUser: 'dev',
  initialRoot: null,
  worktrees: [],
  unavailable: null
}

beforeEach(() => {
  invoke.mockReset().mockResolvedValue([])
})

test('activity is read once per successful listing, even when other projects finish refreshing', async () => {
  const read = createActivityLookup()
  const local = {
    ...remote,
    commonDir: '/demo/.git'
  }

  const pending = read(remote, false)
  expect(read(remote, false)).toBe(pending)
  await pending
  await read(local, false)
  await read(remote, false)
  expect(invoke).toHaveBeenCalledTimes(2)

  await read({ ...remote }, false)
  expect(invoke).toHaveBeenCalledTimes(3)
  expect(invoke).toHaveBeenLastCalledWith('worktree_activity', { commonDir: remote.commonDir })
})

test('waiting for or failing an SSH listing never starts an activity request', () => {
  const read = createActivityLookup()
  for (const status of [{ restoring: true }, { unavailable: 'Offline' }, { activityError: 'Timeout' }]) {
    expect(read({
      ...remote,
      ...status
    }, false)).toBeNull()
  }

  expect(invoke).not.toHaveBeenCalled()
})

test('a failed activity check stays paused until a fresh listing succeeds', async () => {
  const read = createActivityLookup()
  invoke.mockRejectedValueOnce('Connection closed')
  const failure = read(remote, false)
  await expect(failure).rejects.toBe('Connection closed')
  expect(read(remote, false)).toBe(failure)
  expect(invoke).toHaveBeenCalledTimes(1)

  await expect(read({ ...remote }, false)).resolves.toEqual([])
  expect(invoke).toHaveBeenCalledTimes(2)
})
