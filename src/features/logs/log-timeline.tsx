import { type KeyboardEvent, useCallback, useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, type LucideIcon, ZoomIn, ZoomOut } from 'lucide-react'

import type { LogEntry } from './log-types'
import type { CloudLogInterval, CloudLogTimeline } from '@/lib/bindings'

import { Button } from '@/components/ui/button'
import { createTooltipHandle, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { clampTimelineRange, MIN_TIMELINE_SPAN, timelineBounds, type TimelineBucket, timelineBucketInView, timelineBuckets, timelineEntries, type TimelineRange } from './log-timeline-data'

const minuteOptions = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
} satisfies Intl.DateTimeFormatOptions

const dateMinute = new Intl.DateTimeFormat(undefined, minuteOptions)
const dateTime = new Intl.DateTimeFormat(undefined, {
  ...minuteOptions,
  second: '2-digit'
})

const countFormat = new Intl.NumberFormat()

interface TimelineButtonProps {
  icon: LucideIcon
  label: string
  disabled: boolean
  onClick: () => void
}

function TimelineButton({ icon: Icon, label, disabled, onClick }: TimelineButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={(
          <Button
            variant='ghost'
            size='icon'
            disabled={disabled}
            focusableWhenDisabled
          />
        )}
        aria-label={label}
        className='size-6 text-muted-foreground aria-disabled:opacity-40'
        onClick={onClick}
      >
        <Icon aria-hidden='true' />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function entryCount(count: number) {
  return countFormat.format(count) + (count === 1 ? ' entry' : ' entries')
}

function intervalLabel({ start, end }: TimelineRange) {
  return dateTime.formatRange(start, end - 1)
}

function moveBucketFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    return
  }

  const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
  const current = buttons.findIndex((button) => button === event.target)
  if (current < 0) {
    return
  }

  const next = {
    ArrowLeft: Math.max(0, current - 1),
    ArrowRight: Math.min(buttons.length - 1, current + 1),
    Home: 0,
    End: buttons.length - 1
  }

  event.preventDefault()
  buttons[next[event.key as keyof typeof next]]?.focus()
}

interface WorktreeTimelineProps {
  lines: LogEntry[]
  onJump: (index: number) => void
}

interface CloudTimelineProps {
  counts: CloudLogTimeline | null
  cached: boolean
  interval?: CloudLogInterval
  viewedTime?: number | null
  loading: boolean
  error?: string
  loadingInterval: boolean
  onLoadInterval: (interval: CloudLogInterval) => void
}

interface LogTimelineProps {
  source: WorktreeTimelineProps | CloudTimelineProps
}

export function LogTimeline({ source }: LogTimelineProps) {
  const [tooltip] = useState(() => createTooltipHandle<TimelineBucket>())
  const [requestedRange, setRequestedRange] = useState<TimelineRange>()
  const [focusedBucket, setFocusedBucket] = useState<number>()
  const [bucketLimit, setBucketLimit] = useState(32)
  const cloud = 'counts' in source ? source : undefined
  const lines = 'lines' in source ? source.lines : undefined
  const counts = cloud?.counts
  const timestamps = counts?.timestamps
  const entries = useMemo(() => timestamps ? timestamps.map((time) => ({ time })) : timelineEntries(lines ?? []), [timestamps, lines])
  const sampleRate = counts?.sampleRate ?? 1
  const estimated = sampleRate < 1
  const bounds = cloud ? counts?.interval : timelineBounds(entries)
  const range = bounds && (requestedRange ? clampTimelineRange(requestedRange, bounds) : bounds)
  const rangeStart = range?.start
  const rangeEnd = range?.end
  const { buckets, peak } = useMemo(() => {
    const buckets = rangeStart !== undefined && rangeEnd !== undefined
      ? timelineBuckets(entries, {
        start: rangeStart,
        end: rangeEnd
      }, bucketLimit, sampleRate)
      : []

    return {
      buckets,
      peak: Math.max(0, ...buckets.map(({ count }) => count))
    }
  }, [entries, rangeStart, rangeEnd, bucketLimit, sampleRate])

  const interval = cloud?.interval
  const isSelected = (bucket: TimelineBucket) => interval !== undefined && bucket.start < interval.end && bucket.end > interval.start
  const viewedBucket = cloud && !interval ? timelineBucketInView(buckets, cloud.viewedTime) : undefined
  const canSelect = (bucket: TimelineBucket | undefined) => Boolean(bucket && (bucket.count > 0 || estimated || isSelected(bucket) || bucket === viewedBucket))
  const highlightedBucket = buckets.findIndex((bucket) => bucket === viewedBucket || isSelected(bucket))
  const defaultTabStop = highlightedBucket >= 0 ? highlightedBucket : buckets.findIndex(canSelect)
  const tabStop = focusedBucket !== undefined && canSelect(buckets[focusedBucket])
    ? focusedBucket
    : defaultTabStop

  const span = range ? range.end - range.start : 0
  const axisFormat = span < 120_000 ? dateTime : dateMinute
  const cloudLabel = cloud?.loading ? 'Counting matching logs…' : 'Cloud timeline unavailable.'
  const emptyLabel = cloud ? cloudLabel : 'Waiting for timestamped entries.'
  const observeChart = useCallback((element: HTMLDivElement | null) => {
    if (element) {
      // The peak label can change width when the bucket limit changes. Measure both columns together.
      const observer = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width > 0) {
          setBucketLimit(Math.max(8, Math.min(96, Math.floor(entry.contentRect.width / 12))))
        }
      })

      observer.observe(element)
      return () => observer.disconnect()
    }
  }, [])

  function changeRange(start: number, end: number) {
    if (bounds) {
      const next = clampTimelineRange({
        start,
        end
      }, bounds)

      setRequestedRange(next.start === bounds.start && next.end === bounds.end ? undefined : next)
    }
  }

  function selectBucket(bucket: TimelineBucket) {
    if ('onLoadInterval' in source) {
      if (!source.loadingInterval) {
        source.onLoadInterval({
          start: bucket.start,
          end: bucket.end
        })
      }
    } else if (bucket.firstIndex !== undefined) {
      source.onJump(bucket.firstIndex)
    }
  }

  function countLabel(count: number) {
    return (estimated ? 'Estimated ' : '') + entryCount(count)
  }

  return (
    <section
      aria-label='Log timeline'
      className='shrink-0 border-b border-border bg-card px-2.5 pt-1.5 pb-2'
    >
      <div className='flex min-h-6 items-center justify-between gap-2 pl-1'>
        <div className='flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5'>
          <h3 className='text-xs font-medium'>Timeline</h3>
          {estimated && <span className='rounded-sm bg-gold/15 px-1 text-[10px] text-gold'>Estimated</span>}
          {cloud?.cached && <span className='text-[10px] text-muted-foreground'>Cached</span>}
        </div>
        {range && bounds && (
          <div className='flex items-center gap-0.5'>
            <TimelineButton
              icon={ZoomOut}
              label='Zoom out on timeline'
              disabled={span >= bounds.end - bounds.start}
              onClick={() => changeRange(range.end - span * 2, range.end)}
            />
            <TimelineButton
              icon={ZoomIn}
              label='Zoom in on timeline'
              disabled={span <= MIN_TIMELINE_SPAN}
              onClick={() => changeRange(range.end - Math.max(MIN_TIMELINE_SPAN, Math.floor(span / 2)), range.end)}
            />
          </div>
        )}
      </div>
      {range && bounds
        ? (
          <div className='mt-1 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1'>
            <TimelineButton
              icon={ChevronLeft}
              label='Show earlier times'
              disabled={range.start <= bounds.start}
              onClick={() => changeRange(range.start - span, range.start)}
            />
            <div
              ref={observeChart}
              className='grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1'
            >
              <div
                aria-hidden='true'
                className='flex h-12 flex-col justify-between text-right font-mono text-[10px] leading-none text-muted-foreground'
              >
                <span>{countFormat.format(peak || 1)}</span>
                <span>0</span>
              </div>
              <div
                role='group'
                aria-label='Log entries by time'
                className='relative grid h-12 min-w-0 border-y border-border before:pointer-events-none before:absolute before:inset-x-0 before:top-1/2 before:border-t before:border-border/65'
                style={{ gridTemplateColumns: `repeat(${buckets.length}, minmax(0, 1fr))` }}
                onKeyDown={moveBucketFocus}
              >
                {buckets.map((bucket, index) => {
                  const { count } = bucket
                  const selected = isSelected(bucket)
                  const current = bucket === viewedBucket
                  return !canSelect(bucket)
                    ? (
                      <span
                        key={index}
                        aria-hidden='true'
                      />
                    )
                    : (
                      <TooltipTrigger
                        key={index}
                        handle={tooltip}
                        payload={bucket}
                        render={<button type='button' />}
                        aria-label={`${intervalLabel(bucket)}, ${countLabel(count)}. ${cloud ? 'Load logs' : 'Jump to logs'}`}
                        aria-current={current || undefined}
                        aria-pressed={cloud ? selected : undefined}
                        aria-disabled={cloud?.loadingInterval}
                        data-current={current ? '' : undefined}
                        tabIndex={index === tabStop ? 0 : -1}
                        className='group/bar relative min-w-0 cursor-pointer rounded-xs hover:bg-accent focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring aria-disabled:cursor-wait aria-pressed:bg-ring/20 data-current:bg-ring/20'
                        onFocus={() => setFocusedBucket(index)}
                        onClick={() => selectBucket(bucket)}
                      >
                        <span
                          aria-hidden='true'
                          className={count
                            ? 'pointer-events-none absolute inset-x-px bottom-0 min-h-0.5 rounded-t-xs bg-gold/85 group-hover/bar:bg-gold group-focus-visible/bar:bg-gold group-aria-pressed/bar:bg-ring group-data-current/bar:bg-ring'
                            : 'pointer-events-none absolute inset-x-px bottom-0 h-px bg-muted-foreground/30'}
                          style={count ? { height: `${count / peak * 100}%` } : undefined}
                        />
                      </TooltipTrigger>
                    )
                })}
                {peak === 0 && <span className='pointer-events-none absolute inset-0 grid place-items-center text-center text-[11px] text-muted-foreground'>{estimated ? 'No entries in the sample' : 'No entries in this interval'}</span>}
              </div>
              <div
                aria-hidden='true'
                className='col-start-2 flex min-w-0 items-center justify-between gap-2 font-mono text-[10px] leading-tight text-muted-foreground'
              >
                <span className='truncate'>{axisFormat.format(range.start)}</span>
                <span className='hidden truncate @min-[32rem]/log-viewer:inline'>{axisFormat.format(range.start + span / 2)}</span>
                <span className='truncate text-right'>{axisFormat.format(range.end)}</span>
              </div>
            </div>
            <TimelineButton
              icon={ChevronRight}
              label='Show later times'
              disabled={range.end >= bounds.end}
              onClick={() => changeRange(range.end, range.end + span)}
            />
          </div>
        )
        : <p className='px-1 pt-1 text-xs text-muted-foreground'>{emptyLabel}</p>}
      {cloud?.error && (
        <p
          className='mt-1 max-h-20 overflow-auto px-1 text-xs text-muted-foreground'
          role='alert'
        >{cloud.error}</p>
      )}
      <Tooltip handle={tooltip}>
        {({ payload }) => payload && (
          <TooltipContent className='grid max-w-[min(20rem,var(--available-width,100vw))] gap-0.5'>
            <strong>{countLabel(payload.count)}</strong>
            <span>{intervalLabel(payload)}</span>
          </TooltipContent>
        )}
      </Tooltip>
    </section>
  )
}
