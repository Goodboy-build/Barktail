import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { SummaryFieldPath } from '@/features/logs/cloud-logging'
import type { CloudLogPage, CloudLogTimeline, CloudProject, CloudProjectError, CloudProjectLog } from '@/lib/bindings'

import { createLogValueMatcher } from '@/features/logs/log-value-filter'

import { cloudNewerLogSource, cloudOlderLogSource, createCloudWorkspace } from '../cloud-projects'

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

const timelineStart = Date.parse('2026-12-14T09:00:00Z')
const timelineEnd = Date.parse('2026-12-21T09:00:00Z')
const counts: CloudLogTimeline = {
  interval: {
    start: timelineStart,
    end: timelineEnd
  },
  timestamps: [timelineStart, timelineEnd - 60_000],
  sampleRate: 0.1
}

const clickedInterval = {
  start: timelineStart,
  end: timelineStart + 60 * 60 * 1000
}

function timestampedLog(key: string, timestamp: string): CloudProjectLog {
  return {
    ...entry,
    key,
    text: JSON.stringify({
      timestamp,
      textPayload: entry.cloudEntry.message
    }),
    cloudEntry: {
      ...entry.cloudEntry,
      timestamp
    }
  }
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
  vi.setSystemTime(new Date('2026-12-21T17:00:00Z'))
  invoke.mockReset().mockImplementation(async (command) => {
    return command === 'read_cloud_project' || command === 'read_cached_cloud_logs' ? emptyPage : []
  })
})

afterEach(() => {
  vi.useRealTimers()
})

async function openCloudTimeline(viewName: string | null) {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  cloud.select(firstPane, projectId, viewName, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  invoke.mockResolvedValueOnce(counts).mockResolvedValueOnce(null)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection().timeline?.counts).toBe(counts))
  return {
    cloud,
    selection
  }
}

test('preserves the live preview until a timeline interval is selected and scopes older pages to it', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  invoke.mockResolvedValueOnce({
    entries: [entry],
    older: null
  })

  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  const preview = selection().snapshot
  const id = selection().id
  cloud.tailUpdate(firstPane, id, { kind: 'streaming' })

  invoke.mockClear()
  invoke.mockResolvedValueOnce(counts).mockResolvedValueOnce(null)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection().timeline?.counts).toEqual(counts))
  expect(selection().id).toBe(id)
  expect(selection().snapshot).toBe(preview)
  expect(selection().streaming).toBe(true)
  expect(selection().timeline?.interval).toBeUndefined()
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['read_cloud_timeline', 'read_cloud_timeline'])
  expect(invoke).toHaveBeenCalledWith('read_cloud_timeline', {
    projectId,
    viewName: errors.name,
    range: 'week',
    cached: false
  })

  invoke.mockClear().mockResolvedValueOnce(counts)
  cloud.refreshTimeline(firstPane)
  await vi.waitFor(() => expect(selection().timeline?.loading).toBe(false))
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['read_cloud_timeline'])
  expect(selection().id).toBe(id)
  expect(selection().snapshot).toBe(preview)
  expect(selection().streaming).toBe(true)

  const older = {
    timestamp: '2026-12-14T09:30:00Z',
    count: 1
  }

  const recent = timestampedLog('current-error', older.timestamp)
  const olderLog = timestampedLog('older-error', '2026-12-14T09:10:00Z')
  invoke.mockResolvedValueOnce({
    entries: [recent],
    older
  }).mockResolvedValueOnce({
    entries: [olderLog],
    older: {
      timestamp: '2026-12-14T09:10:00Z',
      count: 1
    }
  })

  await cloud.loadInterval(firstPane, clickedInterval)
  expect(selection().timeline?.interval).toEqual(clickedInterval)
  expect(selection().snapshot?.entries).toMatchObject([recent])
  expect(selection().mode).toBe('timeline')
  expect(selection().streaming).toBe(false)
  const args = {
    projectId,
    viewName: errors.name,
    range: 'week',
    interval: clickedInterval
  }

  expect(invoke).toHaveBeenLastCalledWith('read_cloud_project', args)
  await cloud.loadOlder(firstPane)
  expect(invoke).toHaveBeenLastCalledWith('read_cloud_project', {
    ...args,
    before: older
  })

  const history = selection().history
  const pending = deferred<CloudLogPage>()
  invoke.mockClear().mockReturnValueOnce(pending.promise)
  cloud.refresh(firstPane, false)
  expect(invoke).not.toHaveBeenCalled()
  cloud.refresh(firstPane)
  await cloud.loadOlder(firstPane)
  expect(invoke.mock.calls).toEqual([['read_cloud_project', args]])
  expect(selection().timeline?.loadingInterval).toBe(true)
  expect(selection().history).toBe(history)

  const fresh = timestampedLog('new-error', '2026-12-14T09:45:00Z')
  const newCursor = {
    timestamp: '2026-12-14T09:45:00Z',
    count: 1
  }

  pending.resolve({
    entries: [fresh],
    older: newCursor
  })

  await vi.waitFor(() => expect(selection().timeline?.loadingInterval).toBe(false))
  expect(selection().timeline?.interval).toEqual(clickedInterval)
  expect(selection().timeline?.counts).toBe(counts)
  expect(selection().snapshot?.entries).toMatchObject([recent, fresh])
  expect(selection().history?.snapshot.entries).toMatchObject([olderLog, recent, fresh])
  expect(selection().history?.snapshot.entries[0]).toBe(history?.snapshot.entries[0])
  expect(selection().history?.snapshot.entries.at(-1)).toMatchObject({ id: selection().snapshot?.entries.at(-1)?.id })
  await cloud.loadOlder(firstPane)
  expect(invoke).toHaveBeenLastCalledWith('read_cloud_project', {
    ...args,
    before: history?.older
  })

  cloud.setTimeline(firstPane, false)
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  expect(selection().timeline).toBeUndefined()
  expect(invoke).toHaveBeenCalledWith('read_cloud_project', {
    projectId,
    viewName: errors.name,
    range: 'week'
  })
})

test('fills a short timeline selection with preceding pages and keeps the selected bar', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  invoke.mockResolvedValueOnce(counts).mockResolvedValueOnce(null)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection().timeline?.counts).toEqual(counts))

  const interval = {
    start: Date.parse('2026-12-14T11:00:00Z'),
    end: Date.parse('2026-12-14T12:00:00Z')
  }

  const selected = timestampedLog('selected', '2026-12-14T11:30:00Z')
  const preceding = timestampedLog('preceding', '2026-12-14T10:30:00Z')
  const older = {
    timestamp: '2026-12-14T10:30:00Z',
    count: 1
  }

  invoke.mockResolvedValueOnce({
    entries: [selected],
    older: null
  })

  await cloud.loadInterval(firstPane, interval)
  invoke.mockClear().mockResolvedValueOnce({
    entries: [preceding],
    older
  }).mockResolvedValueOnce(emptyPage)

  const args = {
    projectId,
    viewName: errors.name,
    range: 'week',
    interval: {
      start: counts.interval.start,
      end: interval.start
    }
  }

  await cloud.loadOlder(firstPane, true)
  expect(invoke).toHaveBeenLastCalledWith('read_cloud_project', {
    ...args,
    before: null
  })

  expect(selection().history?.snapshot.entries.map(({ key }) => key)).toEqual([preceding.key, selected.key])
  expect(selection().timeline?.interval).toEqual(interval)
  await cloud.loadOlder(firstPane)
  expect(invoke).toHaveBeenLastCalledWith('read_cloud_project', {
    ...args,
    before: older
  })

  expect(cloudOlderLogSource(selection(), undefined)).toBeUndefined()

  const fresh = timestampedLog('new-error', '2026-12-14T11:50:00Z')
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [fresh]
  })

  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(selection().timeline?.loadingInterval).toBe(false))
  expect(selection().history?.context).toEqual(args.interval)
  expect(selection().history?.snapshot.entries.map(({ key }) => key)).toEqual([preceding.key, selected.key, fresh.key])
})

test('keeps the value filter when selecting a bar and pages past hidden rows on both sides', async () => {
  const { cloud, selection } = await openCloudTimeline(errors.name)
  const interval = {
    start: Date.parse('2026-12-17T10:00:00Z'),
    end: Date.parse('2026-12-17T11:00:00Z')
  }

  const selected = timestampedLog('selected', '2026-12-17T10:30:00Z')
  const earlier = timestampedLog('earlier', '2026-12-15T10:30:00Z')
  const later = timestampedLog('later', '2026-12-19T10:30:00Z')
  const before = {
    timestamp: '2026-12-16T10:30:00Z',
    count: 1
  }

  const after = {
    timestamp: '2026-12-18T10:30:00Z',
    count: 1
  }

  const hidden = (timestamp: string) => ({
    ...timestampedLog(timestamp, timestamp),
    text: '{"textPayload":"Other error"}'
  })

  const valueFilter = {
    mode: 'show' as const,
    path: ['textPayload'],
    json: '"An error"'
  }

  cloud.setValueFilter(firstPane, valueFilter)
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [selected]
  })

  await cloud.loadInterval(firstPane, interval)
  expect(selection().valueFilter).toBe(valueFilter)
  expect(selection().timeline?.interval).toEqual(interval)

  const args = {
    projectId,
    viewName: errors.name,
    range: 'week'
  }

  const preceding = {
    start: timelineStart,
    end: interval.start
  }

  invoke.mockClear().mockResolvedValueOnce({
    entries: [hidden(before.timestamp)],
    older: before
  }).mockResolvedValueOnce({
    ...emptyPage,
    entries: [earlier]
  }).mockResolvedValueOnce({
    ...emptyPage,
    entries: [hidden(after.timestamp)],
    newer: after
  }).mockResolvedValueOnce({
    ...emptyPage,
    entries: [later]
  })

  await cloud.loadOlder(firstPane)
  await cloud.loadNewer(firstPane)
  expect(invoke.mock.calls).toEqual([
    ['read_cloud_project', {
      ...args,
      interval: preceding,
      before: null
    }],
    ['read_cloud_project', {
      ...args,
      interval: preceding,
      before
    }],
    ['read_cloud_project', {
      ...args,
      interval: counts.interval,
      after: {
        timestamp: new Date(interval.end).toISOString(),
        count: 0
      }
    }],
    ['read_cloud_project', {
      ...args,
      interval: counts.interval,
      after
    }]
  ])

  expect(cloudOlderLogSource(selection(), undefined)).toBeUndefined()
  expect(cloudNewerLogSource(selection(), undefined)).toBeUndefined()
  expect(selection().timeline?.interval).toEqual(interval)
  const match = createLogValueMatcher(valueFilter)
  const history = selection().history?.snapshot.entries
  expect(history?.filter(match).map(({ key }) => key)).toEqual(['earlier', 'selected', 'later'])
  expect(history).toHaveLength(5)

  cloud.setTimeline(firstPane, false)
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  const live = timestampedLog('live', '2026-12-21T17:01:00Z')
  cloud.tailUpdate(firstPane, selection().id, {
    kind: 'entries',
    entries: [hidden('2026-12-21T17:00:30Z'), live]
  })

  expect(selection().valueFilter).toBe(valueFilter)
  expect(selection().snapshot?.entries.filter(match).map(({ key }) => key)).toEqual(['live'])
})

test('continues reading later cached pages if Cloud access expires while browsing a bar', async () => {
  const { cloud, selection } = await openCloudTimeline(null)
  const selected = timestampedLog('selected', '2026-12-14T09:30:00Z')
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [selected]
  })

  await cloud.loadInterval(firstPane, clickedInterval)

  const first = timestampedLog('first-cached', '2026-12-15T12:00:00.123456789Z')
  const second = timestampedLog('second-cached', '2026-12-16T12:00:00Z')
  const newer = {
    timestamp: first.cloudEntry.timestamp,
    key: first.key
  }

  const args = {
    projectId,
    viewName: null,
    range: 'week',
    interval: counts.interval
  }

  invoke.mockClear()
    .mockRejectedValueOnce(authFailure)
    .mockResolvedValueOnce({
      ...emptyPage,
      entries: [first],
      newer
    })
    .mockResolvedValueOnce({
      ...emptyPage,
      entries: [second]
    })

  await cloud.loadNewer(firstPane)
  await cloud.loadNewer(firstPane)
  expect(invoke.mock.calls).toEqual([
    ['read_cloud_project', {
      ...args,
      after: {
        timestamp: new Date(clickedInterval.end).toISOString(),
        count: 0
      }
    }],
    ['read_cached_cloud_logs', {
      ...args,
      after: {
        timestamp: new Date(clickedInterval.end).toISOString(),
        key: null
      }
    }],
    ['read_cached_cloud_logs', {
      ...args,
      after: newer
    }]
  ])

  expect(selection().history?.snapshot.entries.map(({ key }) => key)).toEqual(['selected', 'first-cached', 'second-cached'])
  expect(cloudNewerLogSource(selection(), cloud.getSnapshot().projects[0].connection)).toBeUndefined()
})

test('keeps later cached pages available after reconnecting when Cloud history is exhausted', async () => {
  const { cloud, selection } = await openCloudTimeline(null)
  const selected = timestampedLog('selected', '2026-12-14T09:30:00Z')
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [selected]
  })

  await cloud.loadInterval(firstPane, clickedInterval)
  await cloud.loadNewer(firstPane)
  expect(selection().timeline?.newer?.cursor).toBeNull()

  invoke.mockRejectedValueOnce(authFailure)
  await cloud.checkConnections()

  const first = timestampedLog('first-cached', '2026-12-15T12:00:00.123456789Z')
  const last = timestampedLog('last-cached', '2026-12-16T12:00:00Z')
  const newer = {
    timestamp: first.cloudEntry.timestamp,
    key: first.key
  }

  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [first],
    newer
  })

  await cloud.loadNewer(firstPane)
  await cloud.checkConnections()
  const connection = cloud.getSnapshot().projects[0].connection
  expect(connection.kind).toBe('connected')
  expect(cloudNewerLogSource(selection(), connection)).toBe('cache')

  invoke.mockClear().mockResolvedValueOnce({
    ...emptyPage,
    entries: [last]
  })

  await cloud.loadNewer(firstPane)
  expect(invoke.mock.calls).toEqual([['read_cached_cloud_logs', {
    projectId,
    viewName: null,
    range: 'week',
    interval: counts.interval,
    after: newer
  }]])

  expect(selection().history?.snapshot.entries.map(({ key }) => key)).toEqual(['selected', 'first-cached', 'last-cached'])
  expect(cloudNewerLogSource(selection(), connection)).toBeUndefined()
})

test('reloads evicted timeline entries after scrolling in the opposite direction', async () => {
  const { cloud, selection } = await openCloudTimeline(null)
  const payload = ' '.repeat(3 * 1024 * 1024)
  const logs = [
    timestampedLog('selected', '2026-12-14T09:30:00Z'),
    timestampedLog('later', '2026-12-15T12:00:00.123456789Z'),
    timestampedLog('last', '2026-12-16T12:00:00Z')
  ].map((log) => ({
    ...log,
    text: log.text + payload
  }))

  const [selected, later, last] = logs
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [selected]
  })

  await cloud.loadInterval(firstPane, clickedInterval)
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [later, last]
  })

  await cloud.loadNewer(firstPane)
  expect(selection().history?.snapshot.entries.map(({ key }) => key)).toEqual(['later', 'last'])

  const args = {
    projectId,
    viewName: null,
    range: 'week',
    interval: counts.interval
  }

  const cursor = {
    timestamp: later.cloudEntry.timestamp,
    count: 0
  }

  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [selected, later]
  })

  await cloud.loadOlder(firstPane)
  expect(invoke).toHaveBeenLastCalledWith('read_cloud_project', {
    ...args,
    before: cursor
  })

  expect(selection().history?.snapshot.entries.map(({ key }) => key)).toEqual(['selected', 'later'])

  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [later, last]
  })

  await cloud.loadNewer(firstPane)
  expect(invoke).toHaveBeenLastCalledWith('read_cloud_project', {
    ...args,
    after: cursor
  })

  expect(selection().history?.snapshot.entries.map(({ key }) => key)).toEqual(['later', 'last'])

  const history = selection().history
  const fresh = timestampedLog('fresh', '2026-12-14T09:45:00Z')
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [fresh]
  })

  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(selection().timeline?.loadingInterval).toBe(false))
  expect(selection().snapshot?.entries.map(({ key }) => key)).toEqual(['selected', 'fresh'])
  expect(selection().history).toBe(history)
})

test('fills an empty cached interval from preceding cached logs while offline', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  invoke.mockRejectedValueOnce(authFailure).mockResolvedValueOnce(emptyPage)
  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('offline'))
  invoke.mockRejectedValueOnce(authFailure).mockResolvedValueOnce(counts)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection().timeline?.cached).toBe(true))

  const interval = {
    start: Date.parse('2026-12-14T11:00:00Z'),
    end: Date.parse('2026-12-14T12:00:00Z')
  }

  invoke.mockClear().mockResolvedValueOnce(emptyPage).mockResolvedValueOnce({
    entries: [timestampedLog('preceding', '2026-12-14T10:45:00Z')],
    older: null
  })

  await cloud.loadInterval(firstPane, interval)
  await cloud.loadOlder(firstPane, true)
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['read_cached_cloud_logs', 'read_cached_cloud_logs'])
  expect(invoke).toHaveBeenLastCalledWith('read_cached_cloud_logs', {
    projectId,
    viewName: errors.name,
    range: 'week',
    interval: {
      start: timelineStart,
      end: interval.start
    },
    before: null
  })

  expect(selection().history?.snapshot.entries.map(({ key }) => key)).toEqual(['preceding'])
  expect(selection().timeline?.interval).toEqual(interval)
  cloud.clear(firstPane)
  expect(cloudOlderLogSource(selection(), {
    kind: 'offline',
    message: 'Offline'
  })).toBeUndefined()
})

test('keeps cached interval logs through a failed refresh and recovers after signing in', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  invoke.mockRejectedValueOnce(authFailure).mockResolvedValueOnce({
    entries: [entry],
    older: null
  })

  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().snapshot?.entries).toMatchObject([entry]))
  const preview = selection().snapshot

  invoke.mockClear()
  invoke.mockRejectedValueOnce(authFailure).mockResolvedValueOnce(counts)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection()?.timeline?.cached).toBe(true))
  expect(selection()?.mode).toBe('offline')
  expect(selection()?.snapshot).toBe(preview)
  expect(invoke.mock.calls).toHaveLength(2)

  const cachedCursor = {
    timestamp: '2026-12-14T09:30:00Z',
    key: entry.key
  }

  invoke.mockResolvedValueOnce({
    entries: [entry],
    older: cachedCursor
  }).mockResolvedValueOnce(emptyPage)

  await cloud.loadInterval(firstPane, clickedInterval)
  expect(selection()?.cached).toBe(true)
  expect(selection()?.snapshot?.entries).toMatchObject([entry])
  const args = {
    projectId,
    viewName: errors.name,
    range: 'week',
    interval: clickedInterval
  }

  expect(invoke).toHaveBeenLastCalledWith('read_cached_cloud_logs', args)
  await cloud.loadOlder(firstPane)
  expect(invoke).toHaveBeenLastCalledWith('read_cached_cloud_logs', {
    ...args,
    before: cachedCursor
  })

  const { snapshot, history } = selection()
  invoke.mockClear().mockRejectedValueOnce(authFailure)
  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(selection().timeline?.intervalError).toBe(authFailure.message))
  expect(invoke.mock.calls).toEqual([['read_cloud_project', args]])
  expect(selection().snapshot).toBe(snapshot)
  expect(selection().history).toBe(history)
  expect(selection().cached).toBe(true)

  const fresh = timestampedLog('new-error', '2026-12-14T09:45:00Z')
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [fresh]
  })

  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(selection().timeline?.loadingInterval).toBe(false))
  expect(invoke).toHaveBeenLastCalledWith('read_cloud_project', args)
  expect(selection().timeline?.intervalError).toBeUndefined()
  expect(selection().snapshot?.entries).toMatchObject([entry, fresh])
  expect(selection().cached).toBe(false)
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')
})

test('refreshes an interval selected from cached counts after fresh counts move the bounds', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  const pending = deferred<CloudLogTimeline>()
  invoke.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(counts)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection().timeline?.cached).toBe(true))
  await cloud.loadInterval(firstPane, clickedInterval)

  pending.resolve({
    ...counts,
    interval: {
      start: counts.interval.start + 1,
      end: counts.interval.end
    }
  })

  await vi.waitFor(() => expect(selection().timeline?.cached).toBe(false))
  invoke.mockClear()
  await cloud.loadInterval(firstPane, {
    ...clickedInterval,
    end: clickedInterval.end + 1
  })

  expect(invoke).not.toHaveBeenCalled()
  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(selection().timeline?.loadingInterval).toBe(false))
  expect(invoke.mock.calls).toEqual([['read_cloud_project', {
    projectId,
    viewName: errors.name,
    range: 'week',
    interval: clickedInterval
  }]])

  expect(selection().timeline?.interval).toEqual(clickedInterval)
})

test('can clear the interval during refresh without restoring rows from the canceled request', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  invoke.mockResolvedValueOnce(counts).mockResolvedValueOnce(null)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection().timeline?.counts).toBe(counts))
  const page = {
    ...emptyPage,
    entries: [entry]
  }

  invoke.mockResolvedValueOnce(page)
  await cloud.loadInterval(firstPane, clickedInterval)
  const pending = deferred<CloudLogPage>()
  invoke.mockReturnValueOnce(pending.promise)
  cloud.refresh(firstPane)
  expect(selection().timeline?.loadingInterval).toBe(true)
  cloud.clear(firstPane)
  pending.resolve(page)
  await pending.promise

  expect(selection().timeline?.loadingInterval).toBe(false)
  expect(selection().snapshot?.entries).toEqual([])
  invoke.mockRejectedValueOnce(authFailure).mockResolvedValueOnce(page)
  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(selection().snapshot?.entries).toMatchObject([entry]))
  expect(selection().cached).toBe(true)
  expect(invoke).toHaveBeenLastCalledWith('read_cached_cloud_logs', {
    projectId,
    viewName: errors.name,
    range: 'week',
    interval: clickedInterval
  })
})

test('keeps older logs and their paging state when opening and closing the timeline', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const older = {
    timestamp: '2026-12-14T09:30:00Z',
    count: 1
  }

  invoke.mockResolvedValueOnce({
    entries: [entry],
    older
  })

  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().older).toEqual(older))
  invoke.mockResolvedValueOnce({
    entries: [{
      ...entry,
      key: 'an-older-error'
    }],
    older: null
  })

  await cloud.loadOlder(firstPane)
  const { id, history, snapshot } = selection()
  expect(history?.snapshot.entries).toHaveLength(2)

  const pending = deferred<CloudLogTimeline>()
  invoke.mockClear().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(null)
  cloud.setTimeline(firstPane, true)
  cloud.setTimeline(firstPane, false)
  pending.resolve(counts)
  await pending.promise

  expect(selection()).toMatchObject({
    id,
    history,
    snapshot,
    mode: 'tail',
    timeline: undefined
  })

  expect(selection().history).toBe(history)
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(['read_cloud_timeline', 'read_cloud_timeline'])
})

test('ignores the unscoped preview when an interval is picked before it returns', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const pending = deferred<CloudLogPage>()
  invoke.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(emptyPage)
  cloud.select(firstPane, projectId, errors.name, 'week')
  invoke.mockResolvedValueOnce(counts).mockResolvedValueOnce(null)
  cloud.setTimeline(firstPane, true)
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().timeline?.counts).toEqual(counts))
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    'read_cloud_project', 'read_cached_cloud_logs', 'read_cloud_timeline', 'read_cloud_timeline'
  ])

  await cloud.loadInterval(firstPane, clickedInterval)
  const snapshot = selection().snapshot
  pending.resolve({
    entries: [entry],
    older: null
  })

  await pending.promise

  expect(selection().snapshot).toBe(snapshot)
  expect(selection().mode).toBe('timeline')
})

test('ignores a failed interval read after the pane has returned to the live preview', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  invoke.mockResolvedValueOnce(counts).mockResolvedValueOnce(null)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection().timeline?.counts).toEqual(counts))

  const interval = deferred<CloudLogPage>()
  const preview = deferred<CloudLogPage>()
  invoke.mockReturnValueOnce(interval.promise).mockReturnValueOnce(preview.promise)
  const loading = cloud.loadInterval(firstPane, clickedInterval)
  cloud.setTimeline(firstPane, false)
  interval.reject(authFailure)
  await loading

  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')
  expect(selection().timeline).toBeUndefined()
  preview.resolve(emptyPage)
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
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

test('recovers the preview with the cached timeline still open after signing in', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  invoke.mockRejectedValueOnce(authFailure).mockResolvedValueOnce({
    ...emptyPage,
    entries: [entry]
  })

  cloud.select(firstPane, projectId, errors.name, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection()).toMatchObject({
    mode: 'offline',
    cached: true,
    snapshot: { entries: [entry] }
  }))

  invoke.mockRejectedValueOnce(authFailure).mockResolvedValueOnce(counts)
  cloud.setTimeline(firstPane, true)
  await vi.waitFor(() => expect(selection().timeline?.cached).toBe(true))
  const { id, snapshot, timeline } = selection()

  invoke.mockClear()
  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  expect(selection().id).toBe(id)
  expect(selection().snapshot).toBe(snapshot)
  expect(selection().timeline).toBe(timeline)
  expect(selection().error).toBe('')
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')
  expect(invoke.mock.calls).toEqual([['read_cloud_project', {
    projectId,
    viewName: errors.name,
    range: 'week'
  }]])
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
  const preferences = {
    showTimeline: true,
    groupByTrace: true
  }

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

  invoke.mockResolvedValueOnce({ showTimeline: true })
  await cloud.setViewer(projectId, 'Filtered', {
    kind: 'showTimeline',
    enabled: true
  })

  invoke.mockResolvedValueOnce(true)
  await cloud.toggleTraceGrouping(projectId, 'Filtered')

  invoke.mockResolvedValueOnce({
    name: 'Renamed',
    filter,
    ...preferences
  })

  await cloud.saveView(projectId, 'Filtered', 'Renamed', filter)
  expect(cloud.getSnapshot().projects[0].views.map((view) => view.name)).toEqual(['Errors', 'Alerts', 'Renamed'])
  expect(cloud.getSnapshot().projects[0].views[2]).toMatchObject(preferences)
  cloud.select(firstPane, projectId, 'Renamed', 'day')
  cloud.select('second', projectId, null, 'week')

  await cloud.removeView(projectId, 'Renamed')
  expect(cloud.getSnapshot().projects[0].views).toEqual(saved.views)
  expect(cloud.getSnapshot().selections.first).toBeUndefined()
  expect(cloud.getSnapshot().selections.second?.viewName).toBeNull()
})

test('saves and removes summary fields on the exact Cloud view without sharing them with its siblings', async () => {
  const cloud = createCloudWorkspace()
  const trace = ['trace']
  const request = ['jsonPayload', 'request.id']
  cloud.restore([{
    ...saved,
    summaryFields: [trace]
  }])

  invoke.mockResolvedValueOnce([request])
  await cloud.setSummaryField(projectId, errors.name, request, true)
  expect(invoke).toHaveBeenCalledWith('set_cloud_summary_field', {
    projectId,
    viewName: errors.name,
    path: request,
    enabled: true
  })

  const project = () => cloud.getSnapshot().projects[0]
  expect(project().summaryFields).toEqual([trace])
  expect(project().views[0].summaryFields).toEqual([request])
  expect(project().views[1].summaryFields).toBeUndefined()

  invoke.mockResolvedValueOnce([])
  await cloud.setSummaryField(projectId, errors.name, request, false)
  expect(project().views[0].summaryFields).toBeUndefined()
  expect(project().summaryFields).toEqual([trace])

  invoke.mockResolvedValueOnce([])
  await cloud.setSummaryField(projectId, null, trace, false)
  expect(invoke).toHaveBeenLastCalledWith('set_cloud_summary_field', {
    projectId,
    viewName: null,
    path: trace,
    enabled: false
  })

  expect(project().summaryFields).toBeUndefined()
})

test('applies queued summary edits and view changes in order', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const path = ['jsonPayload', 'requestId']
  const first = deferred<SummaryFieldPath[]>()
  const renamed = {
    ...errors,
    name: 'Recent errors',
    summaryFields: [path]
  }

  invoke.mockReturnValueOnce(first.promise).mockResolvedValueOnce(renamed)
  const edit = cloud.setSummaryField(projectId, errors.name, path, true)
  const rename = cloud.saveView(projectId, errors.name, renamed.name, errors.filter)
  await Promise.resolve()
  expect(invoke).toHaveBeenCalledTimes(1)
  first.resolve([path])
  await Promise.all([edit, rename])
  expect(cloud.getSnapshot().projects[0].views).toEqual([renamed, saved.views[1]])
})

test('applies queued grouping toggles to the saved view while keeping its siblings independent', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const first = deferred<boolean>()
  const second = deferred<boolean>()
  invoke.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

  const enable = cloud.toggleTraceGrouping(projectId, errors.name)
  const disable = cloud.toggleTraceGrouping(projectId, errors.name)
  await Promise.resolve()
  expect(invoke).toHaveBeenCalledExactlyOnceWith('toggle_cloud_trace_grouping', {
    projectId,
    viewName: errors.name
  })

  first.resolve(true)
  await enable
  expect(cloud.getSnapshot().projects[0].views[0].groupByTrace).toBe(true)
  second.resolve(false)
  await disable
  expect(cloud.getSnapshot().projects[0].views[0].groupByTrace).toBe(false)
  expect(cloud.getSnapshot().projects[0].views[1]).toEqual(saved.views[1])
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

test('adds a Cloud project with the account verified by the native command', async () => {
  const cloud = createCloudWorkspace()
  const account = 'logs@example.com'
  const project = {
    ...saved,
    account
  }

  invoke.mockResolvedValueOnce(project)

  await cloud.connect(projectId, account)

  expect(invoke).toHaveBeenCalledExactlyOnceWith('add_cloud_project', {
    projectId,
    account
  })

  expect(cloud.getSnapshot().projects).toEqual([{
    ...project,
    connection: { kind: 'connected' }
  }])
})

test('reports failed access for a duplicate project only when it uses its saved account', async () => {
  const cloud = createCloudWorkspace()
  const account = 'original@example.com'
  cloud.restore([{
    ...saved,
    account
  }])

  await cloud.checkConnections()
  invoke.mockRejectedValueOnce(authFailure)
  await expect(cloud.connect(projectId, 'denied@example.com')).rejects.toThrow(authFailure.message)
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')

  invoke.mockRejectedValueOnce(authFailure)
  await expect(cloud.connect(projectId, account)).rejects.toThrow(authFailure.message)
  expect(cloud.getSnapshot().projects[0].connection).toEqual({
    kind: 'offline',
    message: authFailure.message
  })
})

test('restarts each affected pane after an account edit and discards its pending results', async () => {
  const cloud = createCloudWorkspace()
  const account = 'replacement@example.com'
  const other = {
    projectId: 'other-project',
    account: 'other@example.com',
    views: []
  }

  const recent = timestampedLog('previous-account', '2026-12-21T12:00:00Z')
  cloud.restore([{
    ...saved,
    account: 'original@example.com'
  }, other])

  invoke.mockResolvedValueOnce({
    entries: [recent],
    older: {
      timestamp: recent.cloudEntry.timestamp,
      count: 1
    }
  })

  cloud.select(firstPane, projectId, null, 'day')
  cloud.select('view', projectId, errors.name, 'week')
  cloud.select('other', other.projectId, null, 'day')
  const panes = () => cloud.getSnapshot().selections
  await vi.waitFor(() => {
    expect(Object.values(panes()).map((pane) => pane?.mode)).toEqual(['tail', 'tail', 'tail'])
  })

  const previous = panes()

  const health = deferred<void>()
  const page = deferred<CloudLogPage>()
  const chart = deferred<CloudLogTimeline>()
  invoke.mockReturnValueOnce(health.promise)
  const checking = cloud.checkConnections()
  invoke.mockReturnValueOnce(page.promise)
  const loading = cloud.loadOlder(firstPane)
  invoke.mockReturnValueOnce(chart.promise).mockResolvedValueOnce(null)
  cloud.setTimeline('view', true)

  invoke.mockResolvedValueOnce(account)
  await cloud.setAccount(projectId, account)
  await vi.waitFor(() => {
    expect(panes().first?.mode).toBe('tail')
    expect(panes().view?.mode).toBe('tail')
  })

  expect(panes().first?.id).not.toBe(previous.first?.id)
  expect(panes().view?.id).not.toBe(previous.view?.id)
  expect(panes().view).toMatchObject({
    viewName: errors.name,
    range: 'week'
  })

  expect(panes().other).toBe(previous.other)

  cloud.tailUpdate(firstPane, previous.first!.id, {
    kind: 'entries',
    entries: [entry]
  })

  page.resolve({
    ...emptyPage,
    entries: [entry]
  })

  chart.resolve(counts)
  health.reject(authFailure)
  await Promise.all([loading, chart.promise, checking])

  expect(panes().first?.snapshot?.entries).toEqual([])
  expect(panes().first?.history).toBeUndefined()
  expect(panes().view?.timeline).toBeUndefined()
  expect(cloud.getSnapshot().projects[0]).toMatchObject({
    account,
    views: saved.views,
    connection: { kind: 'connected' }
  })
})

test.each([
  ['configured account', 'original@example.com'],
  ['active account', undefined]
] as const)('reports a failed recheck of the same %s without replacing its pane', async (_, account) => {
  const cloud = createCloudWorkspace()
  cloud.restore([{
    ...saved,
    account
  }])

  cloud.select(firstPane, projectId, errors.name, 'week')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.mode).toBe('tail'))
  const pane = cloud.getSnapshot().selections.first

  invoke.mockRejectedValueOnce(authFailure)
  await expect(cloud.setAccount(projectId, account)).rejects.toThrow(authFailure.message)
  expect(cloud.getSnapshot().projects[0].connection).toEqual({
    kind: 'offline',
    message: authFailure.message
  })

  expect(cloud.getSnapshot().selections.first).toBe(pane)
})

test('retains the working account on a failed edit and can clear it after a successful check', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([{
    ...saved,
    account: 'original@example.com'
  }])

  cloud.select(firstPane, projectId, errors.name, 'week')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.mode).toBe('tail'))
  const previous = cloud.getSnapshot()

  invoke.mockRejectedValueOnce(authFailure)
  await expect(cloud.setAccount(projectId, 'denied@example.com')).rejects.toThrow(authFailure.message)
  expect(cloud.getSnapshot()).toBe(previous)

  invoke.mockResolvedValueOnce(null)
  await cloud.setAccount(projectId)
  expect(invoke).toHaveBeenCalledWith('set_cloud_project_account', {
    projectId,
    account: undefined
  })

  expect(cloud.getSnapshot().projects[0].account).toBeUndefined()
  expect(cloud.getSnapshot().selections.first?.id).not.toBe(previous.selections.first?.id)
})

test('opens cached Cloud logs even before the network responds and keeps them after a failure', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const pending = deferred<CloudLogPage>()
  const before = {
    timestamp: null,
    key: entry.key
  }

  invoke.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({
    entries: [entry],
    older: before
  })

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

  const older = {
    ...entry,
    key: 'older'
  }

  invoke.mockResolvedValueOnce({
    entries: [older],
    older: null
  })

  await cloud.loadOlder(firstPane)
  expect(invoke).toHaveBeenLastCalledWith('read_cached_cloud_logs', {
    projectId,
    viewName: errors.name,
    range: 'day',
    before
  })

  const workspace = cloud.getSnapshot()
  expect(workspace.selections.first?.history?.snapshot.entries).toMatchObject([older, entry])
  expect(cloudOlderLogSource(workspace.selections.first!, workspace.projects[0].connection)).toBeUndefined()
  expect(invoke.mock.calls.map(([command]) => command)).toEqual([
    'read_cloud_project', 'read_cached_cloud_logs', 'read_cached_cloud_logs'
  ])
})

test('switches an in-flight older read to the cache when access expires', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const timestamp = '2026-12-21T12:00:00Z'
  const newest = {
    ...entry,
    cloudEntry: {
      ...entry.cloudEntry,
      timestamp
    }
  }

  const older = {
    ...newest,
    key: 'older'
  }

  const cursor = {
    timestamp,
    key: newest.key
  }

  const args = {
    projectId,
    viewName: null,
    range: 'week'
  }

  invoke.mockResolvedValueOnce({
    entries: [newest],
    older: {
      timestamp,
      count: 1
    }
  })

  cloud.select(firstPane, projectId, null, 'week')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.mode).toBe('tail'))
  invoke.mockRejectedValueOnce(authFailure)
    .mockResolvedValueOnce({
      entries: [newest],
      older: cursor
    })
    .mockResolvedValueOnce({
      entries: [older],
      older: null
    })

  await cloud.loadOlder(firstPane)

  const workspace = cloud.getSnapshot()
  expect(workspace.projects[0].connection.kind).toBe('offline')
  expect(workspace.selections.first?.history?.snapshot.entries).toMatchObject([older, newest])
  expect(invoke.mock.calls.slice(-3)).toEqual([
    ['read_cloud_project', {
      ...args,
      before: {
        timestamp,
        count: 1
      }
    }],
    ['read_cached_cloud_logs', {
      ...args,
      before: {
        timestamp,
        key: null
      }
    }],
    ['read_cached_cloud_logs', {
      ...args,
      before: cursor
    }]
  ])
})

test('keeps the project online when an earlier health check fails after an older page loads', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const recent = timestampedLog('recent', '2026-12-21T12:00:00Z')
  const older = timestampedLog('older', '2026-12-21T11:00:00Z')
  invoke.mockResolvedValueOnce({
    entries: [recent],
    older: {
      timestamp: recent.cloudEntry.timestamp,
      count: 1
    }
  })

  cloud.select(firstPane, projectId, null, 'day')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.mode).toBe('tail'))

  const check = deferred<void>()
  invoke.mockReturnValueOnce(check.promise).mockResolvedValueOnce({
    ...emptyPage,
    entries: [older]
  })

  const checking = cloud.checkConnections()
  await cloud.loadOlder(firstPane)
  check.reject(authFailure)
  await checking

  const workspace = cloud.getSnapshot()
  expect(workspace.projects[0].connection.kind).toBe('connected')
  expect(workspace.selections.first?.history?.snapshot.entries).toMatchObject([older, recent])
})

test('keeps a newer access failure when an earlier older-page read succeeds', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const recent = timestampedLog('recent', '2026-12-21T12:00:00Z')
  const older = timestampedLog('older', '2026-12-21T11:00:00Z')
  invoke.mockResolvedValueOnce({
    entries: [recent],
    older: {
      timestamp: recent.cloudEntry.timestamp,
      count: 1
    }
  })

  cloud.select(firstPane, projectId, null, 'day')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.mode).toBe('tail'))

  const page = deferred<CloudLogPage>()
  invoke.mockReturnValueOnce(page.promise).mockRejectedValueOnce(authFailure)
  const loading = cloud.loadOlder(firstPane)
  await cloud.checkConnections()
  page.resolve({
    ...emptyPage,
    entries: [older]
  })

  await loading
  const workspace = cloud.getSnapshot()
  expect(workspace.projects[0].connection.kind).toBe('offline')
  expect(workspace.selections.first?.history?.snapshot.entries).toMatchObject([older, recent])
})

test('orders Cloud logs to the nanosecond and preserves equal timestamp order and raw JSON', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const first = timestampedLog('before-second', '2026-12-17T17:07:03.999999999Z')
  const exact = timestampedLog('exact-second', '2026-12-17T17:07:04Z')
  const sameSecond = timestampedLog('same-second', '2026-12-17T18:07:04.0000+01:00')
  const nano = timestampedLog('nanosecond', '2026-12-17T17:07:04.000000001Z')
  const micro = timestampedLog('microsecond', '2026-12-17T16:07:04.000001-01:00')
  const sameMicro = timestampedLog('same-microsecond', '2026-12-17T17:07:04.000001000Z')
  const end = timestampedLog('next-millisecond', '2026-12-17T17:07:04.001Z')
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [sameSecond, end, micro, exact]
  })

  cloud.select(firstPane, projectId, null, 'week')
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  cloud.tailUpdate(firstPane, selection().id, {
    kind: 'entries',
    entries: [nano, sameMicro, first]
  })

  expect(selection().snapshot?.entries).toMatchObject([first, sameSecond, exact, nano, micro, sameMicro, end])
})

test.each([
  ['day', 1],
  ['week', 7],
  ['fortnight', 14],
  ['month', 30]
] as const)('discards delayed live entries outside the %s range', async (range, days) => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  cloud.select(firstPane, projectId, null, range)
  const selection = () => cloud.getSnapshot().selections.first!
  await vi.waitFor(() => expect(selection().mode).toBe('tail'))
  const cutoff = Date.now() - days * 86_400_000
  const boundary = timestampedLog('range-start', new Date(cutoff).toISOString())
  const delayed = timestampedLog('delayed', new Date(cutoff - 1).toISOString().slice(0, -1) + '999999Z')
  const unknown = timestampedLog('unknown', 'Invalid timestamp')
  const previous = selection()
  cloud.tailUpdate(firstPane, previous.id, {
    kind: 'entries',
    entries: [delayed]
  })

  expect(selection()).toBe(previous)
  cloud.tailUpdate(firstPane, previous.id, {
    kind: 'entries',
    entries: [boundary, delayed, entry, unknown]
  })

  expect(selection().snapshot?.entries).toMatchObject([entry, unknown, boundary])
})

test('orders and deduplicates streamed entries, falls back to reads, and clears only visible history', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const older = timestampedLog('older', '2026-12-21T10:00:00Z')
  const newer = timestampedLog('newer', '2026-12-21T10:00:01Z')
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

  const polled = timestampedLog('polled', '2026-12-21T12:15:00Z')
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [polled]
  })

  cloud.refresh(firstPane, false)
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.loading).toBe(false))
  expect(cloud.getSnapshot().selections.first?.history).toBe(first!.history)

  const fresh = timestampedLog('fresh', '2026-12-21T12:30:00Z')
  invoke.mockResolvedValueOnce({
    ...emptyPage,
    entries: [polled, fresh]
  })

  cloud.refresh(firstPane)
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.loading).toBe(false))
  expect(cloud.getSnapshot().selections.first?.history?.snapshot.entries.map(({ key }) => key)).toEqual([
    older.key, recent.key, live.key, polled.key, fresh.key
  ])

  expect(cloud.getSnapshot().selections.first?.history?.older).toBeNull()
  expect(cloud.getSnapshot().selections.second).toBe(second)

  cloud.returnToLive(firstPane)
  expect(cloud.getSnapshot().selections.first?.snapshot?.entries.map(({ key }) => key)).toEqual([recent.key, live.key, polled.key, fresh.key])
  expect(cloud.getSnapshot().selections.first?.history).toBeUndefined()
  cloud.close(firstPane)
  expect(cloud.getSnapshot().selections.second).toBe(second)
})

test('continues past cached pages while keeping the older read in progress', async () => {
  const cloud = createCloudWorkspace()
  cloud.restore([saved])
  const recent = {
    ...entry,
    key: 'recent',
    cloudEntry: {
      ...entry.cloudEntry,
      timestamp: '2026-12-21T12:00:00Z'
    }
  }

  const cached = {
    ...entry,
    key: 'cached',
    cloudEntry: {
      ...entry.cloudEntry,
      timestamp: '2026-12-21T11:00:00Z'
    }
  }

  const older = {
    ...entry,
    key: 'older',
    cloudEntry: {
      ...entry.cloudEntry,
      timestamp: '2026-12-20T11:00:00Z'
    }
  }

  const before = {
    timestamp: '2026-12-21T12:00:00Z',
    count: 1
  }

  const next = {
    timestamp: '2026-12-21T11:00:00Z',
    count: 1
  }

  const firstPage = deferred<CloudLogPage>()
  const secondPage = deferred<CloudLogPage>()
  const check = deferred<void>()
  invoke.mockImplementation(async (command, args) => {
    if (command === 'read_cached_cloud_logs') {
      return {
        entries: [cached],
        older: null
      }
    }

    if (command === 'check_cloud_project') {
      return check.promise
    }

    if (command !== 'read_cloud_project') {
      return []
    }

    if (args.before?.timestamp === next.timestamp) {
      return secondPage.promise
    }

    return args.before
      ? firstPage.promise
      : {
        entries: [recent],
        older: before
      }
  })

  cloud.select(firstPane, projectId, null, 'week')
  await vi.waitFor(() => expect(cloud.getSnapshot().selections.first?.snapshot?.entries).toHaveLength(2))
  const loading = cloud.loadOlder(firstPane)
  const checking = cloud.checkConnections()
  firstPage.resolve({
    entries: [cached],
    older: next
  })

  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('read_cloud_project', {
    projectId,
    viewName: null,
    range: 'week',
    before: next
  }))

  expect(cloud.getSnapshot().selections.first?.loadingOlder).toBe(true)
  secondPage.resolve({
    entries: [older],
    older: null
  })

  await loading
  check.reject(authFailure)
  await checking
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')
  const selection = cloud.getSnapshot().selections.first
  expect(selection?.history?.snapshot.entries.map(({ key }) => key)).toEqual([older.key, cached.key, recent.key])
  expect(selection?.loadingOlder).toBe(false)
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
  first.reject(authFailure)
  await stale
  expect(cloud.getSnapshot().projects[0].connection.kind).toBe('connected')
  expect(cloud.getSnapshot().selections.first?.loadingOlder).toBe(true)
  expect(cloud.getSnapshot().selections.first?.history).toBeUndefined()

  cloud.select(firstPane, projectId, null, 'month')
  second.resolve(emptyPage)
  await current
  expect(cloud.getSnapshot().selections.first?.range).toBe('month')
  expect(cloud.getSnapshot().selections.first?.history).toBeUndefined()
})
