import { beforeEach, expect, test, vi } from 'vitest'

import type { RemoteDirectory } from '@/lib/bindings'

import { childFolderPath, createRemoteDirectoryLookup } from '../remote-directory-browser'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const home: RemoteDirectory = {
  path: '/home/dev',
  parent: '/home',
  directories: ['.hidden', 'Build #5 %']
}

function pendingDirectory() {
  let resolve!: (directory: RemoteDirectory) => void
  let reject!: (error: Error) => void
  const promise = new Promise<RemoteDirectory>((success, failure) => {
    resolve = success
    reject = failure
  })

  return {
    promise,
    resolve,
    reject
  }
}

beforeEach(() => {
  invoke.mockReset()
})

test('lists the remote home and sends child folder paths literally', async () => {
  const browser = createRemoteDirectoryLookup()
  invoke.mockResolvedValueOnce(home)
  await expect(browser.list('dev@build-box', '')).resolves.toEqual({
    directory: home,
    error: ''
  })

  expect(invoke).toHaveBeenLastCalledWith('browse_remote_directory', {
    host: 'dev@build-box',
    folder: ''
  })

  const folder = childFolderPath(home.path, 'Build #5 %')
  expect(childFolderPath('/', 'var')).toBe('/var')
  expect(folder).toBe('/home/dev/Build #5 %')
  invoke.mockResolvedValueOnce({
    path: folder,
    parent: home.path,
    directories: []
  })

  await browser.list('dev@build-box', folder)
  expect(invoke).toHaveBeenLastCalledWith('browse_remote_directory', {
    host: 'dev@build-box',
    folder
  })
})

test('ignores a previous host response after changing hosts', async () => {
  const browser = createRemoteDirectoryLookup()
  const old = pendingDirectory()
  invoke.mockReturnValueOnce(old.promise)
  const connecting = browser.list('old-host', '')
  browser.invalidate()
  old.resolve({
    path: '/root',
    parent: '/',
    directories: []
  })

  await expect(connecting).resolves.toBeNull()
  invoke.mockResolvedValueOnce(home)
  await expect(browser.list('new-host', '')).resolves.toMatchObject({ directory: home })
})

test('returns the latest error and ignores a replaced lookup failure', async () => {
  const browser = createRemoteDirectoryLookup()
  const old = pendingDirectory()
  invoke.mockReturnValueOnce(old.promise)
  const navigation = browser.list('build-box', '/old')
  invoke.mockRejectedValueOnce('Folder does not exist')
  const latest = browser.list('build-box', '/missing')
  old.reject(new Error('SSH connection timed out'))

  await expect(navigation).resolves.toBeNull()
  await expect(latest).resolves.toEqual({
    directory: null,
    error: 'Folder does not exist'
  })
})
