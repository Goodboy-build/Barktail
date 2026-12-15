import { beforeEach, expect, test, vi } from 'vitest'

import type { SavedWorkspace, TailUpdate, WorkspaceView, Worktree } from '@/lib/bindings'

import { createLogReaders } from '@/features/logs/use-log-streams'

import { createWorkspacePanes, restorableView } from '../workspace-panes'

type Receive = (update: TailUpdate) => void
const invoke = vi.hoisted(() => vi.fn())

vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    constructor(public onmessage: Receive) {}
  }
}))

const commonDir = '/demo/.git'

function checkout(root: string, directory = 'tmp/logs'): Worktree {
  return {
    root,
    commonDir,
    logDirectory: root + '/' + directory,
    viewer: {
      follow: true,
      wrapLines: true,
      sourceDisplay: 'text',
      disabledFiles: []
    }
  }
}

function batch(...messages: string[]): TailUpdate {
  return {
    status: {
      kind: 'watching',
      files: ['app.log'],
      warning: null
    },
    lines: messages.map((text) => ({
      source: 'app.log',
      text
    }))
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })

  return {
    resolve,
    promise
  }
}

const channels = new Map<string, Receive>()
let saved: WorkspaceView
let directory = 'tmp/logs'

beforeEach(() => {
  channels.clear()
  directory = 'tmp/logs'
  invoke.mockReset().mockImplementation(async (command, args) => {
    switch (command) {
      case 'start_tail':
        channels.set(args.pane, args.onUpdate.onmessage)
        return checkout(args.folder, directory)
      case 'save_workspace_view':
        saved = args.view
        return
      case 'get_log_settings':
        return { effectiveDirectory: args.worktree + '/' + directory }
      case 'stop_tail':
      case 'update_viewer_settings':
        return
      default:
        throw new Error('Unexpected command ' + command)
    }
  })
})

test('buffers early batches, ignores replaced channels and only notifies the affected pane', async () => {
  const readers = createLogReaders()
  const pending = deferred<Worktree>()
  invoke.mockReturnValueOnce(pending.promise)
  const starting = readers.start('a', '/one')
  const early: Receive = invoke.mock.calls[0][1].onUpdate.onmessage
  early(batch('before'))
  early(batch('ready'))
  await readers.start('b', '/two')
  const other = readers.getSnapshot().b!.feed
  channels.get('b')!(batch('other'))
  pending.resolve(checkout('/one'))
  await starting
  const first = readers.getSnapshot().a!
  expect(first.ready).toBe(true)
  expect(first.feed.getSnapshot().lines.map((line) => line.text)).toEqual(['before', 'ready'])

  const sidebar = vi.fn()
  const sibling = vi.fn()
  readers.subscribe(sidebar)
  other.subscribe(sibling)
  early(batch('later'))
  expect(sidebar).not.toHaveBeenCalled()
  expect(sibling).not.toHaveBeenCalled()

  await readers.start('a', '/three')
  const current = readers.getSnapshot().a!.feed
  early(batch('stale'))
  channels.get('a')!(batch('new'))
  expect(current.getSnapshot().lines.map((line) => line.text)).toEqual(['new'])
  expect(first.feed.getSnapshot().lines).toHaveLength(3)
  readers.clear('a')
  expect(current.getSnapshot().lines).toEqual([])
  expect(other.getSnapshot().lines[0].text).toBe('other')
  await readers.stop('a')
  channels.get('a')!(batch('after close'))
  expect(current.getSnapshot().lines).toEqual([])
})

test('keeps bounded history across oversized updates', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const send = channels.get('a')!
  send(batch(...Array.from({ length: 4000 }, (_, index) => String(index))))
  send(batch('4000'))
  const { lines } = readers.getSnapshot().a!.feed.getSnapshot()
  expect(lines).toHaveLength(3000)
  expect(lines[0].text).toBe('1001')
  expect(lines.at(-1)?.text).toBe('4000')
})

test('orders starts within a pane while a second pane remains usable', async () => {
  const readers = createLogReaders()
  const pending = deferred<Worktree>()
  invoke.mockReturnValueOnce(pending.promise)
  const first = readers.start('a', '/one')
  const second = readers.start('a', '/two')
  await readers.start('b', '/three')
  expect(invoke).toHaveBeenCalledTimes(2)
  expect(readers.getSnapshot().b?.worktree.root).toBe('/three')
  pending.resolve(checkout('/one'))
  await Promise.all([first, second])
  expect(readers.getSnapshot().a?.worktree.root).toBe('/two')
})

function workspace(view: WorkspaceView): SavedWorkspace {
  return {
    view,
    selection: null,
    worktreePreferences: {},
    repositories: [{
      commonDir,
      name: 'demo',
      initialRoot: '/one',
      unavailable: null,
      worktrees: [{
        root: '/one',
        head: null,
        branch: 'main',
        detached: false,
        bare: false,
        locked: false,
        missing: false,
        prunable: false
      }]
    }]
  }
}

test('saves restarted directories and restores independent pane preferences', async () => {
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  await panes.select('first', '/one')
  await panes.split('/one', 'side-by-side')
  const right = saved.activePane
  directory = 'new-logs'
  await panes.refreshDirectories(commonDir, null, {
    defaultDirectory: directory,
    effectiveDirectory: null,
    overrideDirectory: null
  })

  expect(saved.panes.first?.logDirectory).toBe('/one/new-logs')
  expect(saved.panes[right]?.logDirectory).toBe('/one/new-logs')
  await panes.changeViewer(right, {
    kind: 'follow',
    enabled: false
  })

  invoke.mockClear()
  await panes.changeViewer('first', {
    kind: 'files',
    names: ['app.log'],
    enabled: false
  })

  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['update_viewer_settings', 'save_workspace_view'])
  expect(saved.activePane).toBe('first')
  const reopened = createLogReaders()
  await createWorkspacePanes(reopened).restore(workspace(saved))
  const restored = reopened.getSnapshot()
  expect(restored.first?.worktree.viewer.follow).toBe(true)
  expect(restored.first?.worktree.viewer.disabledFiles).toEqual(['app.log'])
  expect(restored[right]?.worktree.viewer.follow).toBe(false)
  expect(restored[right]?.worktree.viewer.disabledFiles).toEqual([])
})

test('restores valid panes and leaves unavailable selections empty', async () => {
  const panes = createWorkspacePanes(createLogReaders())
  await panes.select('first', '/one')
  await panes.split('/missing', 'stacked')
  const input = workspace(saved)
  const view = restorableView(input)
  expect(view.panes.first?.root).toEqual('/one')
  expect(view.panes[view.activePane]).toBeNull()
  input.repositories[0].unavailable = 'offline'
  expect(restorableView(input).panes.first).toBeNull()
})

test('saves successful restarts and keeps the previous reader when another pane fails', async () => {
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  await panes.select('first', '/one')
  await panes.split('/one', 'stacked')
  const other = saved.activePane
  const firstReader = readers.getSnapshot().first
  directory = 'changed'
  invoke.mockRejectedValueOnce(new Error('offline'))
  await expect(panes.refreshDirectories(commonDir, '/one', {
    defaultDirectory: 'tmp/logs',
    overrideDirectory: directory,
    effectiveDirectory: '/one/changed'
  })).rejects.toThrow('offline')

  expect(readers.getSnapshot().first).toBe(firstReader)
  expect(saved.panes.first?.logDirectory).toBe('/one/tmp/logs')
  expect(saved.panes[other]?.logDirectory).toBe('/one/changed')
})

test('queues disk writes without blocking new layout actions or overwriting newer snapshots', async () => {
  const panes = createWorkspacePanes(createLogReaders())
  await panes.split('/one', 'side-by-side')
  const id = saved.layout.id
  const slow = deferred<void>()
  invoke.mockReturnValueOnce(slow.promise)
  const first = panes.resize(id, 35)
  const second = panes.resize(id, 65)
  const third = panes.activate('first')
  expect(panes.getSnapshot().layout).toMatchObject({ percent: 65 })
  expect(panes.getSnapshot().activePane).toBe('first')
  slow.resolve()
  await Promise.all([first, second, third])
  expect(saved.layout).toMatchObject({ percent: 65 })
  expect(saved.activePane).toBe('first')
})
