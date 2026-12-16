import { expect, test } from 'vitest'

import { canRefreshAutomatically, needsReconnect } from '@/features/projects/project-types'

import { remoteStatus } from '../remote-status'

const project = {
  name: 'Demo',
  commonDir: 'ssh://build-box/srv/app/.git',
  sshUser: 'dev',
  initialRoot: null,
  worktrees: [],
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

test('the status tooltip includes the full SSH diagnostic and failed checks pause automatic refreshes', () => {
  const message = 'SSH exited with status 255.\nCheck your connection.'
  for (const error of [{ unavailable: message }, { activityError: message }]) {
    const offline = {
      ...project,
      ...error
    }

    expect(remoteStatus(offline, true)?.description).toBe(message)
    expect(needsReconnect(offline)).toBe(true)
    expect(canRefreshAutomatically(offline)).toBe(false)
  }
})

test('healthy SSH projects and unavailable local repositories still refresh on focus', () => {
  const local = {
    ...project,
    commonDir: '/srv/app/.git',
    unavailable: 'Drive disconnected'
  }

  for (const repository of [local, project]) {
    expect(needsReconnect(repository)).toBe(false)
    expect(canRefreshAutomatically(repository)).toBe(true)
  }

  expect(canRefreshAutomatically({
    ...project,
    restoring: true
  })).toBe(false)
})
