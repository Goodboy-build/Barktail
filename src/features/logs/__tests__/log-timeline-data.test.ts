import { expect, test } from 'vitest'

import type { LogEntry } from '../log-types'

import { clampTimelineRange, timelineBounds, timelineBucketInView, timelineBuckets, timelineEntries } from '../log-timeline-data'

const start = Date.parse('2026-12-21T17:00:00Z')

test('uses entry timestamps before observation time and leaves undated history out of the chart', () => {
  const lines: LogEntry[] = [
    {
      id: 1,
      source: 'app.log',
      text: '[2026-12-21 18:01:00,090999999 +0100] INFO Started'
    },
    {
      id: 2,
      source: 'app.log',
      text: '{"message":"Request"}',
      cloudEntry: {
        message: 'Request',
        timestamp: '2026-12-21T17:00:00Z'
      },
      observedAt: start + 120_000
    },
    {
      id: 3,
      source: 'app.log',
      text: 'Received live',
      observedAt: start + 90_000
    },
    {
      id: 4,
      source: 'app.log',
      text: 'Old line'
    }
  ]

  expect(timelineEntries(lines)).toEqual([
    {
      time: start,
      index: 1
    },
    {
      time: start + 60_090,
      index: 0
    },
    {
      time: start + 90_000,
      index: 2
    }
  ])
})

test('keeps quiet buckets and maps each active bucket to its earliest entry in the original rows', () => {
  const entries = [
    {
      time: start,
      index: 2
    },
    {
      time: start + 3_000,
      index: 4
    },
    {
      time: start + 4_999,
      index: 0
    },
    {
      time: start + 10_000,
      index: 3
    },
    {
      time: start + 15_000,
      index: 1
    }
  ]

  const range = {
    start: start + 3_000,
    end: start + 15_000
  }

  expect(timelineBuckets(entries, range, 3)).toEqual([
    {
      start: start + 3_000,
      end: start + 7_000,
      count: 2,
      firstIndex: 4
    },
    {
      start: start + 7_000,
      end: start + 11_000,
      count: 1,
      firstIndex: 3
    },
    {
      start: start + 11_000,
      end: start + 15_000,
      count: 0
    }
  ])

  expect(timelineBounds(entries)?.end).toBe(start + 15_001)
})

test('clamps a zoomed range when panning beyond the available entries or clearing history', () => {
  const bounds = {
    start,
    end: start + 100_000
  }

  const range = {
    start: start + 90_000,
    end: start + 130_000
  }

  expect(clampTimelineRange(range, bounds)).toEqual({
    start: start + 60_000,
    end: start + 100_000
  })

  const singleEntry = timelineBounds([{
    time: start,
    index: 0
  }])!

  expect(singleEntry).toEqual({
    start,
    end: start + 10_000
  })

  expect(clampTimelineRange(range, singleEntry)).toEqual(singleEntry)
  expect(timelineBounds([])).toBeUndefined()
})

test('highlights the interval in view even when its count is zero', () => {
  const buckets = timelineBuckets([{ time: start + 2_500 }], {
    start,
    end: start + 4_000
  }, 4, 0.1)

  expect(timelineBucketInView(buckets, start + 1_000)).toEqual(buckets[1])
  expect(timelineBucketInView(buckets)).toEqual(buckets[2])
  expect(timelineBucketInView(buckets, null)).toBeUndefined()
  expect(timelineBucketInView(buckets, start - 1)).toBeUndefined()
})

test('shows no highlight for an empty chart until there are visible logs', () => {
  const buckets = timelineBuckets([], {
    start,
    end: start + 4_000
  }, 4)

  expect(timelineBucketInView(buckets)).toBeUndefined()
  expect(timelineBucketInView(buckets, start + 3_900)).toEqual(buckets[3])
})
