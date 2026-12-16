import { describe, expect, it } from 'vitest'

import { remoteHost } from '../remote-path'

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
