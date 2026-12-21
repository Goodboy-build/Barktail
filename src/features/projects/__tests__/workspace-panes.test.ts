import { beforeEach, expect, test, vi } from 'vitest'

import type { CloudPaneSelection, SavedWorkspace, TailUpdate, TerminalDefaults, ViewerDefaults, WorkspaceView, Worktree } from '@/lib/bindings'

import { updateLogFileSearch } from '@/features/logs/log-file-search'
import { createLogReaders } from '@/features/logs/use-log-streams'

import { createCloudWorkspace } from '../cloud-projects'
import { createWorkspacePanes, resolveCloudPreferences, restorableView } from '../workspace-panes'

type Receive = (update: TailUpdate) => void
const invoke = vi.hoisted(() => vi.fn())

vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class {
    constructor(public onmessage: Receive) {}
  }
}))

const commonDir = '/demo/.git'
const terminalDefaults: ViewerDefaults = {
  follow: true,
  wrapLines: true,
  showTimeline: false,
  sourceDisplay: 'text'
}

function checkout(root: string, directory = 'tmp/logs'): Worktree {
  return {
    root,
    commonDir,
    logDirectory: root + '/' + directory,
    viewer: {
      follow: true,
      wrapLines: true,
      showTimeline: false,
      sourceDisplay: 'text',
      selectedFiles: null,
      disabledFiles: []
    }
  }
}

function position(file: string, start = 0) {
  return {
    file,
    start,
    end: start + 10,
    check: 0
  }
}

function batch(...messages: string[]): TailUpdate {
  return {
    status: {
      kind: 'watching',
      files: ['app.log'],
      warning: null
    },
    lines: messages.map((text, index) => ({
      source: 'app.log',
      position: position('app.log', index * 10),
      text
    }))
  }
}

function scan(...files: string[]): TailUpdate {
  return {
    status: {
      kind: 'watching',
      files,
      warning: null
    },
    lines: files.map((source) => ({
      source,
      position: position(source),
      text: 'message'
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
      case 'save_viewer_defaults':
      case 'set_cloud_viewer':
      case 'stop_tail':
      case 'set_tail_files':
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

test.each([
  ['an empty file', batch()],
  ['a missing directory', {
    status: { kind: 'waitingForDirectory' },
    lines: []
  }]
] satisfies [string, TailUpdate][])('timestamps the first live line after %s', async (_label, initial) => {
  const readers = createLogReaders()
  const pending = deferred<Worktree>()
  invoke.mockReturnValueOnce(pending.promise)
  const starting = readers.start('a', '/one')
  const receive: Receive = invoke.mock.calls[0][1].onUpdate.onmessage

  receive(initial)
  const arrival = 1_700_000_000_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(arrival)
  const update = batch('first live line')
  receive({
    ...update,
    lines: update.lines.map((line) => ({
      ...line,
      live: true
    }))
  })

  clock.mockRestore()

  pending.resolve(checkout('/one'))
  await starting
  expect(readers.getSnapshot().a!.feed.getSnapshot().lines[0].observedAt).toBe(arrival)
})

test('uses line provenance for observation times in a mixed batch', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const receive = channels.get('a')!
  const arrival = 1_700_000_000_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(arrival)
  const first = batch('startup preview')
  const mixed = batch('deferred preview', 'appended line')
  receive({
    ...first,
    lines: first.lines.map((line) => ({
      ...line,
      live: false
    }))
  })

  receive({
    ...mixed,
    lines: mixed.lines.map((line, index) => ({
      ...line,
      live: index === 1
    }))
  })

  receive(batch('line from an older agent'))
  clock.mockRestore()

  const { lines } = readers.getSnapshot().a!.feed.getSnapshot()
  expect(lines.map(({ text, observedAt }) => [text, observedAt])).toEqual([
    ['startup preview', undefined],
    ['deferred preview', undefined],
    ['appended line', arrival],
    ['line from an older agent', undefined]
  ])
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

test('a late burst from a hidden source cannot evict visible history', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const send = channels.get('a')!
  send(scan('api.log', 'worker.log'))
  await readers.updateViewer('a', {
    kind: 'toggleFile',
    name: 'worker.log'
  })

  const { feed } = readers.getSnapshot().a!
  expect(invoke).toHaveBeenCalledWith('set_tail_files', {
    pane: 'a',
    files: ['api.log']
  })

  const before = feed.getSnapshot().lines
  const burst = scan('api.log', 'worker.log', 'new.log')
  burst.lines = Array(3000).fill(burst.lines[1])
  send(burst)
  expect(feed.getSnapshot().lines.length).toBe(before.length)
  expect(feed.getSnapshot().lines).toBe(before)
  expect(feed.getSnapshot().status).toEqual(burst.status)

  burst.lines.unshift({
    source: 'api.log',
    position: position('api.log'),
    text: 'still here'
  })

  send(burst)
  expect(feed.getSnapshot().lines.map((line) => line.text)).toEqual(['message', 'message', 'still here'])
  readers.clear('a')
  send(burst)
  expect(feed.getSnapshot().lines.map((line) => line.text)).toEqual(['still here'])
})

test('a rejected search preserves the last accepted filter and keeps live updates usable', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const send = channels.get('a')!
  const files = ['api.log', 'worker.log']
  send(scan(...files))
  const { feed, setFilter } = readers.getSnapshot().a!
  function search(query: string) {
    const { filter, lines } = feed.getSnapshot()
    setFilter(updateLogFileSearch(filter, query, files, lines, null))
  }

  search('api')
  await vi.waitFor(() => expect(readers.isPending('a')).toBe(false))
  invoke.mockRejectedValueOnce('Selection exceeds the SSH request limit')
  search('*')
  await vi.waitFor(() => expect(feed.getSnapshot().filterError).toContain('SSH request limit'))
  expect(feed.getSnapshot().filter.query).toBe('api')
  expect(feed.getSnapshot().status?.kind).toBe('watching')
  readers.clear('a')
  send(scan(...files))
  expect(feed.getSnapshot().lines.map((line) => line.source)).toEqual(['api.log'])
  search('')
  expect(feed.getSnapshot().filterError).toBeUndefined()
})

test('filename searches narrow the live reader and clearing them restores the checked files', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const send = channels.get('a')!
  const files = ['api-1.log', 'worker.log', 'other.log']
  send(scan(...files))
  await readers.updateViewer('a', {
    kind: 'toggleFile',
    name: 'other.log'
  })

  const { feed, setFilter, worktree } = readers.getSnapshot().a!
  function search(query: string) {
    const { filter, lines } = feed.getSnapshot()
    setFilter(updateLogFileSearch(filter, query, files, lines, worktree.viewer.selectedFiles))
  }

  search('api-*')
  await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith('set_tail_files', {
    pane: 'a',
    files: ['api-1.log']
  }))

  readers.clear('a')
  send(scan(...files, 'api-2.log'))
  expect(feed.getSnapshot().lines.map((line) => line.source)).toEqual(['api-1.log'])
  search('')
  await vi.waitFor(() => expect(invoke).toHaveBeenLastCalledWith('set_tail_files', {
    pane: 'a',
    files: ['api-1.log', 'worker.log']
  }))

  send(scan(...files))
  expect(feed.getSnapshot().lines.map((line) => line.source)).toEqual(['api-1.log', 'api-1.log', 'worker.log'])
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

test('resolves rapid toggles against the last successful change in each pane', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  await readers.start('b', '/one')
  const pending = deferred<void>()
  invoke.mockClear().mockReturnValueOnce(pending.promise)
  const follow = {
    kind: 'toggle',
    control: 'follow'
  } as const

  const first = readers.updateViewer('a', follow)
  const second = readers.updateViewer('a', follow)
  await readers.updateViewer('b', {
    kind: 'toggle',
    control: 'wrapLines'
  })

  expect(readers.getSnapshot().b?.worktree.viewer.wrapLines).toBe(false)
  expect(invoke).toHaveBeenCalledTimes(2)
  pending.resolve()
  await Promise.all([first, second])
  expect(invoke.mock.calls.map(([, args]) => args.change)).toEqual([
    {
      kind: 'follow',
      enabled: false
    },
    {
      kind: 'wrapLines',
      enabled: false
    },
    {
      kind: 'follow',
      enabled: true
    },
  ])

  expect(readers.getSnapshot().a?.worktree.viewer.follow).toBe(true)
})

test('toggles a file twice in order even when its first write is pending', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  channels.get('a')!(batch())
  const toggle = {
    kind: 'toggleFile',
    name: 'app.log'
  } as const

  invoke.mockClear()
  await Promise.all([readers.updateViewer('a', toggle), readers.updateViewer('a', toggle)])
  expect(invoke.mock.calls.filter(([name]) => name === 'update_viewer_settings').map(([, args]) => args.change.selected)).toEqual([[], null])
  expect(readers.getSnapshot().a?.worktree.viewer.selectedFiles).toBeNull()
})

test('checkbox and search edits identify changed paths while Select all replaces the default', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const files = ['api.log', 'worker.log']
  channels.get('a')!(scan(...files))
  await readers.updateViewer('a', {
    kind: 'toggleFile',
    name: 'worker.log'
  })

  await readers.updateViewer('a', {
    kind: 'files',
    names: ['api.log'],
    searchFiles: new Set(files),
    enabled: false
  })

  await readers.updateViewer('a', {
    kind: 'files',
    names: files,
    enabled: true
  })

  const changes = invoke.mock.calls.filter(([name]) => name === 'update_viewer_settings').map(([, args]) => args.change)
  expect(changes.map((change) => change.changed)).toEqual([['worker.log'], ['api.log'], null])
  expect(changes.map((change) => change.available)).toEqual([files, files, []])
  expect(changes.map((change) => change.selected)).toEqual([['api.log'], [], null])
})

test('new files stay unchecked in a filtered pane until selected, even during queued writes', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  await readers.start('b', '/one')
  const send = channels.get('a')!
  const selection = () => readers.getSnapshot().a!.worktree.viewer.selectedFiles
  send(scan('api.log', 'worker.log'))
  const pending = deferred<void>()
  invoke.mockReturnValueOnce(pending.promise)
  const follow = readers.updateViewer('a', {
    kind: 'follow',
    enabled: false
  })

  const hide = readers.updateViewer('a', {
    kind: 'toggleFile',
    name: 'worker.log'
  })

  const incoming = scan('api.log', 'worker.log', 'new.log')
  send(incoming)
  channels.get('b')!(incoming)
  pending.resolve()
  await Promise.all([follow, hide])
  expect(selection()).toEqual(['api.log'])
  expect(readers.getSnapshot().b!.worktree.viewer.selectedFiles).toBeNull()
  expect(readers.getSnapshot().a!.feed.getSnapshot().lines.at(-1)?.source).toBe('new.log')

  send(scan('new.log'))
  send(incoming)
  expect(selection()).toEqual(['api.log'])
  await readers.updateViewer('a', {
    kind: 'toggleFile',
    name: 'new.log'
  })

  expect(selection()).toEqual(['api.log', 'new.log'])
  await readers.updateViewer('a', {
    kind: 'files',
    names: ['api.log', 'worker.log', 'new.log'],
    enabled: false
  })

  send(scan('api.log', 'later.log'))
  expect(selection()).toEqual([])
  await readers.updateViewer('a', {
    kind: 'files',
    names: ['api.log', 'later.log'],
    enabled: true
  })

  expect(selection()).toBeNull()
})

test('legacy hidden files use the first non-empty scan when multiple updates precede startup', async () => {
  const readers = createLogReaders()
  const pending = deferred<Worktree>()
  invoke.mockReturnValueOnce(pending.promise)
  const starting = readers.start('a', '/one')
  const send: Receive = invoke.mock.calls[0][1].onUpdate.onmessage
  send(scan())
  send(scan('api.log', 'worker.log'))
  send(scan('api.log', 'worker.log', 'new.log'))
  const legacy = checkout('/one')
  legacy.viewer.disabledFiles = ['worker.log']
  pending.resolve(legacy)
  await starting
  expect(readers.getSnapshot().a!.worktree.viewer.selectedFiles).toEqual(['api.log'])
  expect(invoke).toHaveBeenCalledWith('set_tail_files', {
    pane: 'a',
    files: ['api.log']
  })
})

test('legacy hidden files survive empty scans until logs appear after startup', async () => {
  const readers = createLogReaders()
  const legacy = checkout('/one')
  legacy.viewer.disabledFiles = ['worker.log']
  await readers.start('a', '/one', legacy)
  const send = channels.get('a')!
  send(scan())
  expect(readers.getSnapshot().a!.worktree.viewer.disabledFiles).toEqual(['worker.log'])

  send(scan('api.log', 'worker.log'))
  expect(readers.getSnapshot().a!.worktree.viewer.selectedFiles).toEqual(['api.log'])
  expect(invoke).toHaveBeenCalledWith('set_tail_files', {
    pane: 'a',
    files: ['api.log']
  })
})

test('scrolling pauses one pane before any history fetch without changing the saved preference', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  await readers.start('b', '/one')
  const { a, b } = readers.getSnapshot()
  const stream = a!
  const send = channels.get('a')!
  send(batch('first'))
  invoke.mockClear()
  stream.setScrolledUp(true)
  send(batch('second'))
  expect(stream.feed.getSnapshot().scrolledUp).toBe(true)
  expect(stream.feed.getSnapshot().history).toBeNull()
  expect(b!.feed.getSnapshot().scrolledUp).toBe(false)
  expect(stream.worktree.viewer.follow).toBe(true)

  stream.setScrolledUp(false)
  expect(stream.feed.getSnapshot().scrolledUp).toBe(false)
  expect(stream.feed.getSnapshot().followRequest).toBe(0)
  stream.setScrolledUp(true)
  stream.returnToLive()
  expect(stream.feed.getSnapshot().scrolledUp).toBe(false)
  expect(stream.feed.getSnapshot().followRequest).toBe(1)
  expect(stream.feed.getSnapshot().lines.map((line) => line.text)).toEqual(['first', 'second'])
  expect(invoke).not.toHaveBeenCalled()
})

test('one history request per pane keeps a stable snapshot during live updates', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const send = channels.get('a')!
  const first = scan('api.log', 'worker.log')
  first.lines[0].position = position('api.log', 10)
  send(first)
  await readers.updateViewer('a', {
    kind: 'toggleFile',
    name: 'worker.log'
  })

  const stream = readers.getSnapshot().a!
  const before = stream.feed.getSnapshot().lines[0]
  const result = deferred<TailUpdate['lines']>()
  invoke.mockClear().mockReturnValueOnce(result.promise)
  stream.setScrolledUp(true)
  const loading = stream.loadHistory('older')
  expect(stream.feed.getSnapshot().scrolledUp).toBe(false)
  stream.setScrolledUp(true)
  expect(stream.feed.getSnapshot().scrolledUp).toBe(false)
  await stream.loadHistory('older')
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenCalledWith('read_log_history', {
    pane: 'a',
    newer: false,
    requests: [{
      source: 'api.log',
      anchor: before.position,
      inclusive: false
    }]
  })

  const latest = scan('api.log')
  latest.lines[0].position = position('api.log', 20)
  send(latest)
  result.resolve(scan('api.log').lines)
  await loading
  const { history, lines } = stream.feed.getSnapshot()
  expect(history?.lines).toHaveLength(2)
  expect(history?.lines[1]).toBe(before)
  expect(history?.older.size).toBe(0)
  expect(lines).toHaveLength(3)
  stream.returnToLive()
  const resumed = stream.feed.getSnapshot().history
  expect(resumed?.live).toBe(true)
  expect(resumed?.lines).toEqual([...history!.lines, lines[2]])
  expect(resumed?.lines[1]).toBe(before)
  expect(stream.feed.getSnapshot().lines).toBe(lines)
})

test('scrolling down catches up in small pages and resumes live updates without swapping the window', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const send = channels.get('a')!
  const stream = readers.getSnapshot().a!
  const all = batch(...Array.from({ length: 104 }, (_, index) => String(index)))
  send({
    ...all,
    lines: all.lines.slice(30, 32)
  })

  const original = stream.feed.getSnapshot().lines[0]
  invoke.mockClear().mockResolvedValueOnce(all.lines.slice(0, 30))
  await stream.loadHistory('older')
  const reading = stream.feed.getSnapshot().history!.lines
  expect(reading[30]).toBe(original)
  send({
    ...all,
    lines: all.lines.slice(32, 103)
  })

  expect(stream.feed.getSnapshot().history!.lines).toBe(reading)

  for (const length of [64, 96, 103]) {
    await stream.loadHistory('newer')
    const { history } = stream.feed.getSnapshot()
    expect(history!.live).toBe(false)
    expect(history!.lines).toHaveLength(length)
    expect(history!.lines[30]).toBe(original)
  }

  const before = stream.feed.getSnapshot().history!.lines
  await stream.loadHistory('newer')
  expect(stream.feed.getSnapshot().history!.live).toBe(true)
  expect(stream.feed.getSnapshot().followRequest).toBe(0)
  expect(stream.feed.getSnapshot().history!.lines).toBe(before)
  send({
    ...all,
    lines: all.lines.slice(103)
  })

  expect(stream.feed.getSnapshot().history!.lines.map((line) => line.text)).toEqual(all.lines.map((line) => line.text))
  expect(invoke).toHaveBeenCalledTimes(1)
})

test('an empty history response leaves the first live line visible', async () => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const send = channels.get('a')!
  send(batch())
  const stream = readers.getSnapshot().a!
  const result = deferred<TailUpdate['lines']>()
  invoke.mockReturnValueOnce(result.promise)
  const loading = stream.loadHistory('older')
  await Promise.resolve()
  send(batch('first line'))
  result.resolve([])
  await loading

  const { history, lines } = stream.feed.getSnapshot()
  expect(history).toBeNull()
  expect(lines.map((line) => line.text)).toEqual(['first line'])
})

test.each(['clear', 'search', 'replace', 'live'])('ignores a pending history page after %s', async (action) => {
  const readers = createLogReaders()
  await readers.start('a', '/one')
  const first = scan('api.log')
  first.lines[0].position = position('api.log', 10)
  channels.get('a')!(first)
  const stream = readers.getSnapshot().a!
  const result = deferred<TailUpdate['lines']>()
  invoke.mockReturnValueOnce(result.promise)
  const loading = stream.loadHistory('older')
  await Promise.resolve()
  if (action === 'clear') {
    readers.clear('a')
  } else if (action === 'search') {
    stream.setFilter({
      query: 'other',
      files: new Set(['api.log'])
    })
  } else if (action === 'replace') {
    await readers.start('a', '/two')
  } else {
    stream.returnToLive()
  }

  result.resolve(scan('api.log').lines)
  await loading
  expect(readers.getSnapshot().a!.feed.getSnapshot().history).toBeNull()
})

function workspace(view: WorkspaceView): SavedWorkspace {
  return {
    view,
    cloudProjects: [],
    viewerDefaults: {
      ...terminalDefaults,
      cloudRange: 'day'
    },
    selection: null,
    worktreePreferences: {},
    repositories: [{
      commonDir,
      name: 'demo',
      sshUser: null,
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
  channels.get('first')!(scan('app.log', 'worker.log'))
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

  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['update_viewer_settings', 'set_tail_files', 'save_workspace_view'])
  expect(saved.activePane).toBe('first')
  const reopened = createLogReaders()
  await createWorkspacePanes(reopened).restore(workspace(saved))
  expect(invoke).toHaveBeenCalledWith('start_tail', expect.objectContaining({
    pane: 'first',
    fileSelections: { '/one/new-logs': ['worker.log'] }
  }))

  expect(invoke).toHaveBeenCalledWith('start_tail', expect.objectContaining({
    pane: right,
    fileSelections: { '/one/new-logs': null }
  }))

  channels.get('first')!(scan('app.log', 'worker.log', 'new.log'))
  const restored = reopened.getSnapshot()
  expect(restored.first?.worktree.viewer.follow).toBe(true)
  expect(restored.first?.worktree.viewer.selectedFiles).toEqual(['worker.log'])
  expect(restored[right]?.worktree.viewer.follow).toBe(false)
  expect(restored[right]?.worktree.viewer.selectedFiles).toBeNull()
})

test('directory restarts preserve pane controls and keep file selections local to each folder', async () => {
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  await panes.select('first', '/one')
  await panes.split('/one', 'side-by-side')
  const right = saved.activePane
  channels.get('first')!(scan('app.log', 'api.log'))
  await panes.changeViewer('first', {
    kind: 'follow',
    enabled: false
  })

  await panes.changeViewer('first', {
    kind: 'files',
    names: ['app.log'],
    enabled: false
  })

  await panes.changeViewer(right, {
    kind: 'wrapLines',
    enabled: false
  })

  await panes.changeViewer(right, {
    kind: 'sourceDisplay',
    display: 'icon'
  })

  await panes.changeViewer(right, {
    kind: 'toggle',
    control: 'showTimeline'
  })

  async function switchDirectory(next: string) {
    directory = next
    await panes.refreshDirectories(commonDir, '/one', {
      defaultDirectory: 'tmp/logs',
      effectiveDirectory: '/one/' + directory,
      overrideDirectory: directory
    })
  }

  const other = checkout('/one', 'other')
  other.viewer.selectedFiles = ['other.log']
  invoke.mockResolvedValueOnce(other)
  await switchDirectory('other')
  expect(saved.panes.first?.viewer).toMatchObject({
    follow: false,
    wrapLines: true,
    showTimeline: false,
    selectedFiles: ['other.log']
  })

  expect(saved.panes[right]?.viewer).toMatchObject({
    follow: true,
    wrapLines: false,
    showTimeline: true,
    sourceDisplay: 'icon'
  })

  await switchDirectory('tmp/logs')
  expect(saved.panes.first?.viewer?.selectedFiles).toEqual(['api.log'])
  expect(saved.panes[right]?.viewer?.selectedFiles).toBeNull()
  const reopened = createLogReaders()
  await createWorkspacePanes(reopened).restore(workspace(saved))
  expect(reopened.getSnapshot().first?.worktree.viewer.follow).toBe(false)
  expect(reopened.getSnapshot()[right]?.worktree.viewer.sourceDisplay).toBe('icon')
  expect(reopened.getSnapshot()[right]?.worktree.viewer.showTimeline).toBe(true)
})

test('reselecting a disconnected worktree preserves viewer controls in that pane', async () => {
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  const root = 'ssh://build-box/home/dev/project'
  await panes.select('first', root)
  await panes.split(root, 'side-by-side')
  const sibling = saved.activePane
  await panes.changeViewer('first', {
    kind: 'follow',
    enabled: false
  })

  const old = readers.getSnapshot().first!.feed
  const siblingReader = readers.getSnapshot()[sibling]
  channels.get('first')!({
    status: {
      kind: 'unavailable',
      message: 'SSH connection closed'
    },
    lines: []
  })

  await panes.select('first', root)
  expect(readers.getSnapshot().first?.feed).not.toBe(old)
  expect(readers.getSnapshot()[sibling]).toBe(siblingReader)
  expect(saved.panes.first?.viewer?.follow).toBe(false)
  expect(saved.panes[sibling]?.viewer?.follow).toBe(true)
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

test('saves summary fields for each pane independently, even when both open the same worktree', async () => {
  const panes = createWorkspacePanes(createLogReaders())
  await panes.select('first', '/one')
  const requestId = ['jsonPayload', 'request.id']
  await panes.setSummaryField('first', requestId, true)
  await panes.split('/one', 'side-by-side')
  const right = saved.activePane
  expect(saved.summaryFields).toEqual({ first: [requestId] })

  const attempt = ['items', 0, 'attempt']
  await panes.setSummaryField(right, attempt, true)
  await panes.move(right, 'first', 'center')
  const reopened = createWorkspacePanes(createLogReaders())
  await reopened.restore(workspace(saved))
  expect(reopened.getSnapshot().summaryFields).toEqual({
    first: [requestId],
    [right]: [attempt]
  })

  await reopened.select('first', '/two')
  expect(saved.summaryFields?.first).toEqual([requestId])
  await reopened.setSummaryField('first', requestId, false)
  expect(saved.summaryFields).toEqual({ [right]: [attempt] })
  await reopened.close(right)
  expect(saved.summaryFields).toEqual({})
})

function savedSplit() {
  const remote = {
    ...checkout('ssh://devbox/src/demo'),
    commonDir: 'ssh://devbox/src/demo/.git'
  }

  remote.viewer.follow = false
  const input = workspace({
    layout: {
      kind: 'split',
      direction: 'side-by-side',
      id: 'split',
      percent: 50,
      first: {
        kind: 'pane',
        id: 'local'
      },
      second: {
        kind: 'pane',
        id: 'remote'
      }
    },
    activePane: 'remote',
    panes: {
      local: checkout('/one'),
      remote
    }
  })

  const project = {
    ...input.repositories[0],
    commonDir: remote.commonDir,
    initialRoot: null,
    worktrees: [{
      ...input.repositories[0].worktrees[0],
      root: remote.root
    }]
  }

  const pending = {
    ...project,
    worktrees: [],
    restoring: true
  }

  input.repositories.push(pending)

  return {
    input,
    project,
    remote
  }
}

test('only a manual reconnect restarts disconnected panes for that SSH project', async () => {
  const { project, remote } = savedSplit()
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  for (const pane of ['remote', 'healthy']) {
    invoke.mockImplementationOnce(async (_, args) => {
      channels.set(pane, args.onUpdate.onmessage)
      return structuredClone(remote)
    })

    await readers.start(pane, remote.root)
  }

  await readers.start('local', '/one')
  const offline: TailUpdate = {
    status: {
      kind: 'unavailable',
      message: 'SSH connection closed'
    },
    lines: []
  }

  channels.get('remote')!(offline)
  channels.get('healthy')!(batch('still running'))
  channels.get('local')!(offline)
  const before = readers.getSnapshot()
  invoke.mockClear()
  await panes.restoreRemote(project)
  expect(invoke).not.toHaveBeenCalled()

  invoke.mockResolvedValueOnce(structuredClone(remote))
  await panes.restoreRemote(project, true)
  expect(invoke).toHaveBeenCalledTimes(1)
  expect(invoke).toHaveBeenCalledWith('start_tail', expect.objectContaining({
    pane: 'remote',
    folder: remote.root
  }))

  expect(readers.getSnapshot().remote?.feed).not.toBe(before.remote?.feed)
  expect(readers.getSnapshot().healthy).toBe(before.healthy)
  expect(readers.getSnapshot().local).toBe(before.local)
})

test('a failed reconnect still opens deferred panes and reports the restart error', async () => {
  const { input, project, remote } = savedSplit()
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  await panes.restore(input)
  vi.spyOn(readers, 'reconcile').mockRejectedValueOnce(new Error('Restart failed'))
  invoke.mockResolvedValueOnce(structuredClone(remote))

  await expect(panes.restoreRemote(project, true)).rejects.toThrow('Restart failed')
  expect(readers.getSnapshot().remote?.worktree.root).toBe(remote.root)
  expect(readers.getSnapshot().local?.worktree.root).toBe('/one')
})

test('a failed SSH start keeps the saved selection through a layout save and reconnect', async () => {
  const { input, project, remote } = savedSplit()
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  await panes.restore(input)
  invoke.mockRejectedValueOnce(new Error('Offline'))
  await expect(panes.restoreRemote(project)).rejects.toThrow('Offline')
  await panes.resize('split', 60)
  expect(saved.panes.remote).toEqual(remote)

  invoke.mockResolvedValueOnce({
    ...remote,
    viewer: checkout(remote.root).viewer
  })

  await panes.restoreRemote(project, true)
  expect(readers.getSnapshot().remote?.worktree).toEqual(remote)
  invoke.mockClear()
  await panes.restoreRemote(project)
  expect(invoke).not.toHaveBeenCalled()
})

test('opens local panes first even when pending SSH worktrees are cached', async () => {
  const { input, project, remote } = savedSplit()
  input.repositories[1].worktrees = project.worktrees
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  await panes.restore(input)
  expect(readers.getSnapshot().local?.worktree.root).toBe('/one')
  expect(readers.getSnapshot().remote).toBeUndefined()
  expect(invoke).toHaveBeenCalledTimes(1)
  await panes.activate('local')
  expect(saved.panes.remote).toEqual(remote)

  const incoming = deferred<Worktree>()
  invoke.mockReturnValueOnce(incoming.promise)
  const connecting = panes.restoreRemote(project)
  await panes.resize('split', 60)
  expect(saved.panes.remote).toEqual(remote)
  incoming.resolve({
    ...remote,
    viewer: {
      ...remote.viewer,
      follow: true
    }
  })

  await connecting
  expect(readers.getSnapshot().remote?.worktree.viewer.follow).toBe(false)
  expect(panes.getSnapshot().activePane).toBe('local')
})

test('opens the first available SSH checkout when there is no saved layout or local fallback', async () => {
  const { input, project, remote } = savedSplit()
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  await panes.restore({
    ...input,
    view: null,
    repositories: input.repositories.slice(1)
  })

  expect(invoke).not.toHaveBeenCalled()
  await panes.restoreRemote(project)
  expect(readers.getSnapshot().first?.worktree.root).toBe(remote.root)
})

test('a delayed SSH listing cannot replace a new selection or reopen a closed pane', async () => {
  const { input, project } = savedSplit()
  for (const action of ['select', 'close', 'remove', 'missing']) {
    const readers = createLogReaders()
    const panes = createWorkspacePanes(readers)
    await panes.restore(input)
    if (action === 'select') {
      await panes.select('remote', '/one')
    } else if (action === 'close') {
      await panes.close('remote')
    } else if (action === 'remove') {
      panes.forgetRemote(project.commonDir)
    } else {
      await panes.restoreRemote({
        ...project,
        worktrees: []
      })
    }

    invoke.mockClear()
    await panes.restoreRemote(project)
    expect(invoke).not.toHaveBeenCalled()
    expect(readers.getSnapshot().remote?.worktree.root).toBe(action === 'select' ? '/one' : undefined)
  }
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

test('restores a worktree and its summary fields beside Cloud splits', async () => {
  const readers = createLogReaders()
  const panes = createWorkspacePanes(readers)
  const source: CloudPaneSelection = {
    projectId: 'sample-project',
    viewName: 'Errors',
    range: 'day'
  }

  await panes.select('first', '/one')
  const local = readers.getSnapshot().first
  const requestId = ['jsonPayload', 'requestId']
  await panes.setSummaryField('first', requestId, true)
  await panes.splitCloud(source, 'side-by-side')
  const right = panes.getSnapshot().activePane
  await panes.splitCloud(source, 'stacked')
  const below = panes.getSnapshot().activePane

  expect(saved.cloudPanes?.[below]).toEqual({
    ...source,
    viewer: terminalDefaults
  })

  expect(saved.summaryFields).toEqual({ first: [requestId] })
  expect(readers.getSnapshot().first).toBe(local)
  expect(readers.getSnapshot()[right]).toBeUndefined()
  expect(saved.panes).toMatchObject({
    first: { root: '/one' },
    [right]: null,
    [below]: null
  })

  const reopenedReaders = createLogReaders()
  const reopened = createWorkspacePanes(reopenedReaders)
  const input = workspace(saved)
  input.cloudProjects = [{
    projectId: source.projectId,
    views: [{
      name: 'Errors',
      filter: 'severity >= ERROR'
    }]
  }]

  await reopened.restore(input)
  expect(reopened.getSnapshot().cloudPanes).toEqual(saved.cloudPanes)
  expect(reopened.getSnapshot().summaryFields).toEqual({ first: [requestId] })
  expect(reopenedReaders.getSnapshot().first?.worktree.root).toBe('/one')
  await reopened.close(below)
  expect(saved.cloudPanes?.[below]).toBeUndefined()
  expect(saved.cloudPanes?.[right]?.viewName).toBe('Errors')
})

test('remembers each Cloud range and display settings across source switches, splits and workspace restore', async () => {
  const cloud = createCloudWorkspace()
  const panes = createWorkspacePanes(createLogReaders())
  const errors: CloudPaneSelection = {
    projectId: 'sample-project',
    viewName: 'Errors',
    range: 'day'
  }

  const alerts = {
    ...errors,
    viewName: 'Alerts'
  }

  const allLogs = {
    ...errors,
    viewName: null
  }

  cloud.restore([{
    projectId: errors.projectId,
    views: [
      {
        name: 'Errors',
        filter: 'severity = ERROR'
      },
      {
        name: 'Alerts',
        filter: 'severity = ALERT'
      }
    ]
  }])

  function preferences(pane: string) {
    return resolveCloudPreferences(panes.getSnapshot().cloudPanes, cloud.getSnapshot().projects)?.[pane]
  }

  await panes.selectCloud('first', errors)
  await panes.splitCloud(errors, 'side-by-side')
  const right = panes.getSnapshot().activePane
  invoke.mockResolvedValueOnce({ range: 'fortnight' })
  await cloud.setViewer(errors.projectId, errors.viewName, {
    kind: 'range',
    range: 'fortnight'
  })

  expect(invoke).toHaveBeenCalledWith('set_cloud_viewer', {
    projectId: errors.projectId,
    viewName: 'Errors',
    change: {
      kind: 'range',
      range: 'fortnight'
    }
  })

  const errorsPreferences = {
    range: 'fortnight',
    viewer: {
      wrapLines: false,
      follow: false,
      showTimeline: true,
      sourceDisplay: 'icon'
    }
  }

  invoke.mockResolvedValueOnce({
    ...errorsPreferences,
    showTimeline: true
  })

  await cloud.setViewer(errors.projectId, errors.viewName, {
    kind: 'showTimeline',
    enabled: true
  })

  expect(preferences('first')).toMatchObject(errorsPreferences)
  expect(preferences(right)).toMatchObject(errorsPreferences)

  await panes.selectCloud('first', alerts)
  expect(preferences('first')).toMatchObject({
    range: 'day',
    viewer: terminalDefaults
  })

  await panes.selectCloud('first', allLogs)
  expect(preferences('first')).toMatchObject({
    range: 'day',
    viewer: terminalDefaults
  })

  invoke.mockResolvedValueOnce({ range: 'month' })
  await cloud.setViewer(errors.projectId, null, {
    kind: 'range',
    range: 'month'
  })

  expect(preferences('first')?.range).toBe('month')
  expect(preferences(right)).toMatchObject(errorsPreferences)
  await panes.select('first', '/one')
  await panes.selectCloud('first', errors)
  expect(preferences('first')).toMatchObject(errorsPreferences)
  await panes.selectCloud('first', allLogs)
  expect(preferences('first')?.range).toBe('month')

  const reopened = createWorkspacePanes(createLogReaders())
  const projects = cloud.getSnapshot().projects
  await reopened.restore({
    ...workspace(saved),
    cloudProjects: projects
  })

  const restored = resolveCloudPreferences(reopened.getSnapshot().cloudPanes, projects)
  expect(restored?.first).toMatchObject({
    range: 'month',
    viewer: terminalDefaults
  })

  expect(restored?.[right]).toMatchObject(errorsPreferences)
})

test('uses saved Terminal defaults for Cloud panes without display settings and for new splits', async () => {
  const panes = createWorkspacePanes(createLogReaders())
  const source: CloudPaneSelection = {
    projectId: 'sample-project',
    viewName: null
  }

  const initial = workspace({
    layout: {
      kind: 'pane',
      id: 'first'
    },
    activePane: 'first',
    panes: { first: null },
    cloudPanes: { first: source }
  })

  initial.cloudProjects = [{
    projectId: source.projectId,
    views: []
  }]

  const initialViewer: ViewerDefaults = {
    follow: false,
    wrapLines: false,
    showTimeline: true,
    sourceDisplay: 'icon'
  }

  initial.viewerDefaults = {
    ...initialViewer,
    cloudRange: 'week'
  }

  await panes.restore(initial)
  expect(panes.getSnapshot().cloudPanes?.first).toMatchObject({
    range: 'week',
    viewer: initialViewer
  })

  const newViewer: ViewerDefaults = {
    ...initialViewer,
    showTimeline: false,
    sourceDisplay: 'hidden'
  }

  const newDefaults: TerminalDefaults = {
    ...newViewer,
    cloudRange: 'month'
  }

  await panes.saveViewerDefaults(newDefaults)
  expect(invoke).toHaveBeenCalledWith('save_viewer_defaults', { defaults: newDefaults })
  await panes.splitCloud(source, 'side-by-side')
  const split = panes.getSnapshot().activePane
  expect(saved.cloudPanes?.[split]).toMatchObject({
    range: 'month',
    viewer: newViewer
  })

  expect(saved.cloudPanes?.first).toMatchObject({
    range: 'week',
    viewer: initialViewer
  })

  await panes.selectCloud(split, {
    ...source,
    viewName: 'Errors'
  })

  expect(saved.cloudPanes?.[split]).toMatchObject({
    range: 'month',
    viewer: newViewer
  })
})
