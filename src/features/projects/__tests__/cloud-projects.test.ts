import { beforeEach, expect, test, vi } from 'vitest'

import type { CloudLogPage, CloudProject, CloudProjectError, CloudProjectLog } from '@/lib/bindings'

import { createCloudWorkspace } from '../cloud-projects'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const projectId = 'sample-project'
const firstPane = 'first'
const errors = {
  name: 'Errors',
  filter: '-- Fetch errors\nseverity >= ERROR'
}

const saved: CloudProject = {
  projectId,
  views: [errors, {
    name: 'Alerts',
    filter: 'severity = ALERT'
  }]
}

const authFailure: CloudProjectError = {
  kind: 'connection',
  message: 'Sign in with gcloud auth login.'
}

const entry: CloudProjectLog = {
  key: 'an-error',
  text: '{"textPayload":"An error"}',
  source: 'stderr',
  cloudEntry: {
    severity: 'ERROR',
    message: 'An error'
  }
}

const emptyPage: CloudLogPage = {
  entries: [],
  older: null
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((success, failure) => {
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
  invoke.mockReset().mockImplementation(async (command) => command === 'read_cloud_project' ? emptyPage : [])
})

test('restores views before checking access and checks each project once during an in-flight pass', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved, {
    projectId: 'other-project',
    views: []
  }])

  const first = deferred<void>()
  invoke.mockReturnValueOnce(first.promise)
  expect(cloud.getSnapshot().projects[0].views).toEqual(saved.views)
  expect(invoke).not.toHaveBeenCalled()

  const checks = cloud.checkConnections()
  await cloud.checkConnections()
  expect(invoke.mock.calls).toEqual([['check_cloud_project', { projectId }]])
  first.reject(authFailure)
  await checks
  expect(invoke.mock.calls).toEqual([
    ['check_cloud_project', { projectId }],
    ['check_cloud_project', { projectId: 'other-project' }]
  ])

  expect(cloud.getSnapshot().projects[0].connection).toEqual({
    kind: 'offline',
    message: authFailure.message
  })

  expect(cloud.getSnapshot().projects[0].views).toEqual(saved.views)
})

test('keeps visible entries through an expired session and clears it on a successful retry', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [entry]
  })

  cloud.select(firstPane, projectId, errors.name, 'day')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.snapshot?.entries).toMatchObject([entry]))
  const loaded = cloud.getSnapshot().selections.first?.snapshot

  invoke.mockRejectedValueOnce(authFailure)
  await cloud.checkConnections()
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('offline')
  expect(cloud.getSnapshot().selections.first?.snapshot).toBe(loaded)

  invoke.mockRejectedValueOnce(authFailure)
  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.error).toBe(authFailure.message))
  expect(cloud.getSnapshot().selections.first?.snapshot).toBe(loaded)

  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.loading).toBe(false))
  expect(cloud.getSnapshot().selections.first?.snapshot).toBe(loaded)
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')
  expect(cloud.getSnapshot().selections.first?.error).toBe('')
})

test('reports a malformed filter in its view and keeps project access online', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  await cloud.checkConnections()
  invoke.mockRejectedValueOnce({
    kind: 'filter',
    message: 'Invalid Cloud Logging filter.'
  })

  cloud.select(firstPane, projectId, errors.name, 'day')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.error).toBe('Invalid Cloud Logging filter.'))
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')
  expect(cloud.getSnapshot().projects[0].views).toEqual(saved.views)
})

test('ignores a stale access failure after a newer read succeeds', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const pending = deferred<void>()
  invoke.mockReturnValueOnce(pending.promise)
  const checks = cloud.checkConnections()

  cloud.select(firstPane, projectId, null, 'day')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.loading).toBe(false))
  pending.reject(authFailure)
  await checks
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')
})

test('bounds concurrent reads and skips selections the user has left', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const first = deferred<CloudLogPage>()
  const second = deferred<CloudLogPage>()
  const pending = [first.promise, second.promise]
  invoke.mockImplementation((command) => command === 'read_cloud_project' ? pending.shift() ?? Promise.resolve(emptyPage) : Promise.resolve([]))
  const reads = () => invoke.mock.calls.filter(([command]) => command === 'read_cloud_project')

  cloud.select(firstPane, projectId, null, 'day')
  cloud.select(firstPane, projectId, errors.name, 'day')
  cloud.select(firstPane, projectId, null, 'day')
  cloud.select(firstPane, projectId, 'Alerts', 'day')
  expect(reads()).toHaveLength(2)
  expect(cloud.getSnapshot().selections.first?.viewName).toBe('Alerts')

  first.resolve({
    ...emptyPage,
    entries: [entry]
  })

  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.loading).toBe(false))
  expect(reads()).toHaveLength(3)
  expect(reads().at(-1)).toEqual(['read_cloud_project', {
    projectId,
    viewName: 'Alerts',
    range: 'day'
  }])

  second.resolve({
    ...emptyPage,
    entries: [entry]
  })

  await second.promise
  expect(cloud.getSnapshot().selections.first?.snapshot?.entries).toEqual([])
})

test('shows the saved project as unavailable when a health check cannot complete', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  invoke.mockRejectedValueOnce({
    kind: 'request',
    message: 'Could not load settings'
  })

  await cloud.checkConnections()
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('offline')
  expect(cloud.getSnapshot().projects[0].views).toEqual(saved.views)
})

test('saves and edits a view verbatim and closes only its panes after removal', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const filter = '  -- New\n-logName = "projects/sample-project/logs/noise"\n'
  invoke.mockResolvedValueOnce({
    name: 'Filtered',
    filter
  })

  const created = await cloud.saveView(projectId, null, 'Filtered', filter)
  expect(invoke).toHaveBeenCalledWith('save_cloud_log_view', {
    projectId,
    oldName: null,
    name: 'Filtered',
    filter
  })

  expect(created).toEqual({
    name: 'Filtered',
    filter
  })

  invoke.mockResolvedValueOnce({
    name: 'Renamed',
    filter
  })

  await cloud.saveView(projectId, 'Filtered', 'Renamed', filter)
  expect(cloud.getSnapshot().projects[0].views.map((view) => view.name)).toEqual(['Errors', 'Alerts', 'Renamed'])
  cloud.select(firstPane, projectId, 'Renamed', 'day')
  cloud.select('second', projectId, null, 'week')

  await cloud.removeView(projectId, 'Renamed')
  expect(cloud.getSnapshot().projects[0].views).toEqual(saved.views)
  expect(cloud.getSnapshot().selections.first).toBeUndefined()
  expect(cloud.getSnapshot().selections.second?.viewName).toBeNull()
})

test('deduplicates an existing project and discards a late read after removal', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  await cloud.connect(projectId)
  expect(cloud.getSnapshot().projects).toHaveLength(1)
  expect(cloud.getSnapshot().projects[0].views).toEqual(saved.views)
  const late = deferred<CloudLogPage>()
  invoke.mockReturnValueOnce(late.promise)
  cloud.select(firstPane, projectId, errors.name, 'day')

  await cloud.removeProject(projectId)
  late.resolve({
    ...emptyPage,
    entries: [entry]
  })

  await late.promise
  expect(cloud.getSnapshot().projects).toEqual([])
  expect(cloud.getSnapshot().selections.first).toBeUndefined()
})

test('opens cached Cloud logs even before the network responds and keeps them after a failure', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const pending = deferred<CloudLogPage>()
  invoke.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([entry])
  cloud.select(firstPane, projectId, errors.name, 'day')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first).toMatchObject({
    cached: true,
    loading: true,
    snapshot: { entries: [entry] }
  }))

  pending.reject(authFailure)
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first).toMatchObject({
    mode: 'offline',
    error: authFailure.message,
    snapshot: { entries: [entry] }
  }))
})

test('orders and deduplicates streamed entries, falls back to reads, and clears only visible history', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const older = {
    ...entry,
    key: 'older',
    cloudEntry: {
      ...entry.cloudEntry,
      timestamp: '2026-01-01T10:00:00Z'
    }
  }

  const newer = {
    ...entry,
    key: 'newer',
    cloudEntry: {
      ...entry.cloudEntry,
      timestamp: '2026-01-01T10:00:01Z'
    }
  }

  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [newer]
  })

  cloud.select(firstPane, projectId, null, 'day')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.mode).toBe('tail'))
  const id = cloud.getSnapshot().selections.first!.id
  cloud.tailUpdate(firstPane, id, {
    kind: 'entries',
    entries: [newer, older]
  })

  expect(cloud.getSnapshot().selections.first?.snapshot?.entries.map((log) => log.key)).toEqual(['older', 'newer'])

  cloud.tailUpdate(firstPane, id, {
    kind: 'finished',
    error: {
      kind: 'request',
      message: 'Live tail ended.'
    }
  })

  expect(cloud.getSnapshot().selections.first?.mode).toBe('poll')
  cloud.clear(firstPane)
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [older, newer, entry]
  })

  cloud.refresh(firstPane, false)
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.snapshot?.entries).toMatchObject([entry]))
  expect(cloud.getSnapshot().selections.first?.mode).toBe('poll')

  cloud.select(firstPane, projectId, errors.name, 'day')
  cloud.tailUpdate(firstPane, id, {
    kind: 'entries',
    entries: [older]
  })

  expect(cloud.getSnapshot().selections.first?.snapshot).toBeNull()
})

test('loads older entries in the selected split while both live streams stay independent', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const recent = {
    ...entry,
    cloudEntry: {
      ...entry.cloudEntry,
      timestamp: '2026-12-21T12:00:00Z'
    }
  }

  const older = {
    ...recent,
    key: 'older',
    cloudEntry: {
      ...recent.cloudEntry,
      timestamp: '2026-12-15T12:00:00Z'
    }
  }

  const live = {
    ...recent,
    key: 'live'
  }

  const before = {
    timestamp: '2026-12-21T12:00:00Z',
    count: 1
  }

  invoke.mockImplementation(async (command, args) => {
    if (command === 'read_cloud_project') {
      if (args.before) {
        return {
          ...emptyPage,
          entries: [older]
        }
      }

      return {
        entries: [recent],
        older: before
      }
    }

    return []
  })

  cloud.select(firstPane, projectId, errors.name, 'week')
  cloud.select('second', projectId, errors.name, 'month')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.second?.mode).toBe('tail'))
  await cloud.loadOlder(firstPane)
  expect(invoke).toHaveBeenCalledWith('read_cloud_project', {
    projectId,
    viewName: errors.name,
    range: 'week',
    before
  })

  expect(cloud.getSnapshot().selections.first?.history?.snapshot.entries.map(({ key }) => key)).toEqual([older.key, recent.key])

  const { first, second } = cloud.getSnapshot().selections
  cloud.tailUpdate(firstPane, first!.id, {
    kind: 'entries',
    entries: [live]
  })

  expect(cloud.getSnapshot().selections.first?.history).toBe(first!.history)
  expect(cloud.getSnapshot().selections.second).toBe(second)

  cloud.returnToLive(firstPane)
  expect(cloud.getSnapshot().selections.first?.snapshot?.entries.map(({ key }) => key)).toEqual([recent.key, live.key])
  expect(cloud.getSnapshot().selections.first?.history).toBeUndefined()
  cloud.close(firstPane)
  expect(cloud.getSnapshot().selections.second).toBe(second)
})

test('discards older replies from a cleared pane or a replaced range', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const first = deferred<CloudLogPage>()
  const second = deferred<CloudLogPage>()
  const pages = [first, second]
  invoke.mockImplementation(async (command, args) => {
    if (command !== 'read_cloud_project') {
      return []
    }

    if (args.before) {
      return pages.shift()!.promise
    }

    return {
      entries: [entry],
      older: {
        timestamp: '2026-12-21T12:00:00Z',
        count: 1
      }
    }
  })

  cloud.select(firstPane, projectId, null, 'week')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.loading).toBe(false))
  const stale = cloud.loadOlder(firstPane)
  cloud.clear(firstPane)
  const current = cloud.loadOlder(firstPane)
  first.resolve(emptyPage)
  await stale
  expect(cloud.getSnapshot().selections.first?.loadingOlder).toBe(true)
  expect(cloud.getSnapshot().selections.first?.history).toBeUndefined()

  cloud.select(firstPane, projectId, null, 'month')
  second.resolve(emptyPage)
  await current
  expect(cloud.getSnapshot().selections.first?.range).toBe('month')
  expect(cloud.getSnapshot().selections.first?.history).toBeUndefined()
})
