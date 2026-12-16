import { describe, expect, it } from 'vitest'

import { projectLocationLabel, remoteHost, remotePathDetails, worktreePaneLabel } from '../remote-path'

describe('remoteHost', () => {
  it.each([
    ['ssh://BuildHost/srv/repos/barktail/.git', 'BuildHost'],
    ['ssh://Deploy@build-01.internal/srv/repos/[branch] #1?50%/', 'Deploy@build-01.internal'],
    ['ssh://192.0.2.10/', '192.0.2.10'],
  ])('returns the original SSH destination from %s', (path, host) => {
    expect(remoteHost(path)).toBe(host)
  })

  it.each([
    '/Users/dev/checkout/.git',
    '/Users/dev/ssh://BuildHost/checkout',
    'ssh://BuildHost',
    'ssh:///srv/checkout',
    'ssh://-oProxyCommand/srv/checkout',
    'ssh://build-01:22/srv/checkout',
  ])('ignores paths without a valid SSH destination in %s', (path) => {
    expect(remoteHost(path)).toBeNull()
  })
})

describe('projectLocationLabel', () => {
  it.each([
    ['/srv/app/.git', null, 'App'],
    ['ssh://BuildHost/srv/app/.git', 'deploy', 'App on deploy@BuildHost'],
    ['ssh://BuildHost/srv/app/.git', null, 'App on BuildHost'],
    ['ssh://Admin@BuildHost/srv/app/.git', 'deploy', 'App on Admin@BuildHost'],
  ])('labels the project at %s with SSH login %s', (path, user, label) => {
    const remote = remotePathDetails(path, user)
    expect(projectLocationLabel('App', remote?.host ?? null)).toBe(label)
  })
})

describe('worktreePaneLabel', () => {
  it('shows the SSH destination and literal path when the worktree entry is missing', () => {
    const root = 'ssh://BuildHost/srv/App #2?50%'
    expect(worktreePaneLabel(root, undefined, 'deploy')).toBe('SSH deploy@BuildHost · /srv/App #2?50%')
    expect(worktreePaneLabel(root, undefined)).toBe('SSH BuildHost · /srv/App #2?50%')
  })

  it('shows the project and worktree names with the SSH destination when available', () => {
    expect(worktreePaneLabel('ssh://Admin@BuildHost/srv/app', 'App · main', 'deploy')).toBe('SSH Admin@BuildHost · App · main')
  })

  it('shows the original label and path for local worktrees', () => {
    expect(worktreePaneLabel('/srv/app', 'App · main')).toBe('App · main')
    expect(worktreePaneLabel('/srv/app', undefined)).toBe('/srv/app')
  })
})
