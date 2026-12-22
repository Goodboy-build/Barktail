import { expect, test } from 'vitest'

import type { CloudConnection, CloudProjectSelection } from '../cloud-projects'
import type { CloudProjectLog } from '@/lib/bindings'

import { HISTORY_LIMIT } from '@/features/logs/log-history'
import { parseLogTimestamp } from '@/features/logs/log-timestamp'

import { advanceCloudHistory, applyCloudHistoryPage, cachedHistoryPageRequest, cloudHistoryPageRequest, mergeCloudLogEntries, planCloudHistory } from '../cloud-log-history'

const target = {
  projectId: 'sample-project',
  viewName: null,
  range: 'week'
} as const

const timestamp = '2026-12-21T12:00:00Z'
const recent: CloudProjectLog = {
  key: 'recent',
  source: 'stderr',
  text: '{"textPayload":"Error"}',
  cloudEntry: {
    message: 'Error',
    timestamp
  }
}

const snapshot = {
  id: 1,
  entries: [{
    ...recent,
    id: 1
  }]
}

const selection: CloudProjectSelection = {
  ...target,
  id: 1,
  pane: 'first',
  snapshot,
  older: {
    timestamp,
    count: 1
  },
  loading: false,
  error: '',
  mode: 'tail',
  streaming: true,
  cached: false
}

function logTime({ cloudEntry }: CloudProjectLog) {
  return parseLogTimestamp(cloudEntry.timestamp)
}

test('starts cached paging at the visible timestamp when there is no known cache cursor', () => {
  const offline: CloudConnection = {
    kind: 'offline',
    message: 'Sign in again.'
  }

  const read = planCloudHistory(selection, offline, 'older')!
  expect(read.source).toBe('cache')
  expect(cachedHistoryPageRequest(read)).toStrictEqual({
    ...target,
    before: {
      timestamp,
      key: null
    }
  })

  expect(planCloudHistory({
    ...selection,
    cachedOlder: null
  }, offline, 'older')).toBeUndefined()
})

test('ends paging when Cloud repeats the cursor from an overlapping page', () => {
  const read = planCloudHistory(selection, undefined, 'older')!
  expect(cloudHistoryPageRequest(read)).toStrictEqual({
    ...target,
    before: selection.older
  })

  const page = {
    entries: [recent],
    older: selection.older
  }

  const advanced = advanceCloudHistory(read, {
    source: 'cloud',
    page
  })

  const next = applyCloudHistoryPage(selection, snapshot, advanced, page.entries, false)
  expect(next.loadingOlder).toBe(false)
  expect(next.history?.older).toBeNull()
  expect(planCloudHistory(next, undefined, 'older')).toBeUndefined()
})

test('keeps the cursor for the next click after five pages hidden by a value filter', () => {
  let current: CloudProjectSelection = {
    ...selection,
    valueFilter: {
      mode: 'show',
      path: ['textPayload'],
      json: '"Error"'
    }
  }

  let read = planCloudHistory(current, undefined, 'older')!
  let lastRowId = snapshot.entries.length
  for (let pageNumber = 1; pageNumber <= 5; pageNumber++) {
    const page = {
      entries: [{
        ...recent,
        key: `hidden-${pageNumber}`,
        text: '{"textPayload":"Warning"}',
        cloudEntry: {
          ...recent.cloudEntry,
          message: 'Warning'
        }
      }],
      older: {
        timestamp,
        count: pageNumber + 1
      }
    }

    const merged = mergeCloudLogEntries(current, page.entries, 'older', logTime, lastRowId)
    lastRowId = merged.lastRowId
    read = advanceCloudHistory(read, {
      source: 'cloud',
      page
    })

    current = applyCloudHistoryPage(current, merged.snapshot, read, page.entries, false)
    expect(current.loadingOlder).toBe(pageNumber < 5)
  }

  expect(current.history?.older).toEqual({
    timestamp,
    count: 6
  })
})

test('keeps a full live window and advances row IDs for entries trimmed out of it', () => {
  const full = {
    ...snapshot,
    entries: Array.from({ length: HISTORY_LIMIT }, (_, index) => ({
      ...recent,
      key: `row-${index}`,
      id: index + 1
    }))
  }

  const older = {
    ...recent,
    key: 'older',
    cloudEntry: {
      ...recent.cloudEntry,
      timestamp: '2026-12-21T11:00:00Z'
    }
  }

  const merged = mergeCloudLogEntries({
    ...selection,
    snapshot: full
  }, [older, older], 'latest', logTime, HISTORY_LIMIT)

  expect(merged.snapshot).toBe(full)
  expect(merged.lastRowId).toBe(HISTORY_LIMIT + 1)
})
