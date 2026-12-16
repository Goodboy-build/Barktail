import { expect, test } from 'vitest'

import { remoteStatus } from '../remote-status'

const project = {
  commonDir: 'ssh://build-box/srv/app/.git',
  sshUser: 'dev',
  unavailable: null
}

test('only remote projects show a status dot', () => {
  expect(remoteStatus({
    ...project,
    commonDir: '/srv/app/.git'
  }, false)).toBeNull()
})

test('a saved SSH project is connecting until the first listing completes', () => {
  expect(remoteStatus({
    ...project,
    sshUser: null,
    restoring: true
  }, false)).toMatchObject({
    host: 'build-box',
    label: 'Connecting'
  })
})

test('a saved alias keeps its last known account while connecting and offline', () => {
  expect(remoteStatus({
    ...project,
    restoring: true
  }, false)?.host).toBe('dev@build-box')

  expect(remoteStatus({
    ...project,
    unavailable: 'Offline'
  }, true)).toMatchObject({
    host: 'dev@build-box',
    label: 'Repository unavailable'
  })
})

test('shows the remote account for an SSH alias and preserves an explicit destination', () => {
  expect(remoteStatus(project, false)).toMatchObject({
    label: 'Online',
    host: 'dev@build-box'
  })

  expect(remoteStatus({
    ...project,
    commonDir: 'ssh://user@192.0.2.10/srv/app/.git'
  }, false)?.host).toBe('user@192.0.2.10')
})

test('distinguishes stale activity from an unavailable repository', () => {
  expect(remoteStatus(project, true)?.label).toBe('Activity unavailable')
  expect(remoteStatus({
    ...project,
    sshUser: null,
    unavailable: 'Could not list worktrees'
  }, true)).toMatchObject({
    label: 'Repository unavailable',
    host: 'build-box'
  })
})
