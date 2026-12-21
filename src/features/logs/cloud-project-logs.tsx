import { useRef, useState } from 'react'
import { ChevronDown, Info, RefreshCw } from 'lucide-react'

import type { LogSummaryFields } from './cloud-logging'
import type { TraceGroupingControl } from './log-controls'
import type { CloudViewerChange } from './log-types'
import type { CloudConnection, CloudProjectSelection } from '@/features/projects/cloud-projects'
import type { CloudLogInterval, CloudLogRange, ViewerDefaults } from '@/lib/bindings'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cloudOlderLogSource } from '@/features/projects/cloud-projects'
import { cn } from '@/lib/utils'

import { LogControls } from './log-controls'
import { LogTimeline } from './log-timeline'
import { parseLogTimestamp } from './log-timestamp'
import { cloudLogRangeLabels } from './log-types'
import { LogViewer } from './log-viewer'

const MAX_FILL_PAGES_WITHOUT_PROGRESS = 5

interface CloudProjectLogsProps {
  selection: CloudProjectSelection
  connection: CloudConnection
  busy: boolean
  filter?: string
  traceGrouping?: TraceGroupingControl
  viewer: ViewerDefaults
  shortcutsEnabled: boolean
  summaryFields: LogSummaryFields
  onRefreshLogs: () => void
  onRefreshTimeline: () => void
  onChangeViewer: (change: CloudViewerChange) => void
  onClear: () => void
  onLoadInterval: (interval: CloudLogInterval) => void
  onLoadOlder: (fill?: boolean) => void
  onReturnToLive: () => void
}

interface IntervalFillAttempt {
  interval: CloudLogInterval | undefined
  snapshot: CloudProjectSelection['snapshot']
  missingHeight: number
  precedingInterval: boolean
  pagesWithoutProgress: number
}

export function CloudProjectLogs({ selection, connection, busy, filter, traceGrouping, viewer, shortcutsEnabled, summaryFields, onRefreshLogs, onRefreshTimeline, onChangeViewer, onClear, onLoadInterval, onLoadOlder, onReturnToLive }: CloudProjectLogsProps) {
  const { projectId, viewName, range, loading, snapshot, mode, streaming, cached, liveMessage, history, loadingOlder, historyError, timeline } = selection
  const lines = history?.snapshot.entries ?? snapshot?.entries ?? []
  const [scrolledUp, setScrolledUp] = useState(false)
  const [followRequest, setFollowRequest] = useState(0)
  const [viewedTime, setViewedTime] = useState<number | null>()
  const fillAttempt = useRef<IntervalFillAttempt>(null)
  const { follow, wrapLines, showTimeline, sourceDisplay } = viewer
  const error = selection.error || (connection.kind === 'offline' ? connection.message : '')
  const interval = timeline?.interval
  const intervalError = timeline?.intervalError
  const loadError = intervalError || historyError
  const loadingInterval = timeline?.loadingInterval ?? false
  const timelineError = timeline?.error
  let refreshTarget = 'Cloud logs'
  let refreshError = error
  let refreshing = loading
  let onRefresh = onRefreshLogs
  if (interval) {
    refreshTarget = 'Cloud interval logs'
    refreshError = intervalError || error
    refreshing = loadingInterval
  } else if (showTimeline && !error) {
    refreshTarget = 'Cloud timeline'
    refreshError = timelineError ?? ''
    refreshing = timeline?.loading ?? false
    onRefresh = onRefreshTimeline
  }

  const refreshLabel = `${refreshError ? 'Retry' : 'Refresh'} ${refreshTarget}`

  const paused = scrolledUp || history !== undefined
  const following = !interval && follow && !paused
  const canLoadOlder = Boolean(cloudOlderLogSource(selection, connection))
  const canFillInterval = timeline?.contextStart !== undefined && snapshot && !busy && !loadingOlder && !loadingInterval && !loadError
    && Boolean(cloudOlderLogSource(selection, connection, true))

  const latestTime = parseLogTimestamp(lines.at(-1)?.cloudEntry.timestamp).milliseconds
  const currentTime = viewedTime === undefined && Number.isFinite(latestTime) ? latestTime : viewedTime

  let emptyMessage: string | undefined
  if (interval) {
    if (loadingOlder) {
      emptyMessage = 'Loading older logs…'
    } else if (!loadingInterval && !loadError) {
      emptyMessage = cached ? 'No cached entries in this interval.' : 'No matching entries in this interval.'
    }
  } else if (!error && !loading) {
    emptyMessage = viewName ? 'Waiting for entries that match this view.' : 'Waiting for Cloud logs.'
  }

  let olderLabel = historyError ? 'Retry loading older logs' : 'Load older logs'
  if (loadingOlder) {
    olderLabel = 'Loading older logs…'
  }

  let status = 'Connecting to live tail…'
  if (interval) {
    if (loadingInterval) {
      status = 'Loading interval logs…'
    } else if (intervalError && !snapshot) {
      status = 'Interval logs unavailable'
    } else {
      status = cached ? 'Showing cached logs' : 'Viewing selected interval'
    }
  } else if (error) {
    status = lines.length ? 'Showing cached logs' : 'Cloud logs unavailable'
  } else if (loading && mode === 'pending') {
    status = cached ? 'Loading newer logs…' : 'Loading Cloud logs…'
  } else if (streaming) {
    status = 'Streaming Cloud logs'
  } else if (mode === 'poll') {
    status = 'Checking for new entries every 5s'
  }

  function toggleFollow() {
    if (paused || !follow) {
      onReturnToLive()
      setScrolledUp(false)
      setFollowRequest((request) => request + 1)
      if (follow) {
        return
      }
    }

    onChangeViewer({
      kind: 'follow',
      enabled: !follow
    })
  }

  function fillInterval(missingHeight: number) {
    const precedingInterval = !canLoadOlder
    const visible = history?.snapshot ?? snapshot
    const previous = fillAttempt.current
    const stalled = previous && previous.interval === interval && previous.precedingInterval === precedingInterval && missingHeight >= previous.missingHeight
    // Collapsed traces can absorb a whole page without adding a visible row.
    const pagesWithoutProgress = stalled ? previous.pagesWithoutProgress + 1 : 0
    if (stalled && (previous.snapshot === visible || pagesWithoutProgress >= MAX_FILL_PAGES_WITHOUT_PROGRESS)) {
      return
    }

    fillAttempt.current = {
      interval,
      snapshot: visible,
      missingHeight,
      precedingInterval,
      pagesWithoutProgress
    }

    onLoadOlder(true)
  }

  return (
    <section
      className='viewer @container/log-viewer'
      aria-label='Google Cloud logs'
    >
      <div className='flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card py-1 ps-1 pe-3 text-xs @max-[14rem]/log-viewer:gap-1 @max-[14rem]/log-viewer:pe-1'>
        <div className='flex min-w-0 items-center gap-1'>
          <Tooltip>
            <TooltipTrigger
              render={(
                <Button
                  variant='ghost'
                  size='icon'
                />
              )}
              aria-label='Cloud Logging source'
              className='text-muted-foreground @max-[14rem]/log-viewer:size-6'
            >
              <Info aria-hidden='true' />
            </TooltipTrigger>
            <TooltipContent
              side='bottom'
              align='start'
              className='grid max-w-[min(32rem,var(--available-width,100vw))] wrap-anywhere'
            >
              <span className='font-semibold'>{projectId}</span>
              {filter && <span className='font-mono whitespace-pre-wrap'>{filter}</span>}
              {liveMessage && <span>{liveMessage}</span>}
            </TooltipContent>
          </Tooltip>
          <p
            role='status'
            className='flex min-w-0 items-center gap-2'
          >
            <span
              aria-hidden='true'
              className={cn('status-dot', streaming && !error && 'live', error && 'bg-(--error)')}
            />
            <span className='truncate'>{status}</span>
          </p>
          <Tooltip>
            <TooltipTrigger
              render={(
                <Button
                  variant='ghost'
                  size='icon'
                  disabled={refreshing || busy}
                  focusableWhenDisabled
                />
              )}
              aria-label={refreshLabel}
              className='text-muted-foreground aria-disabled:opacity-50 @max-[14rem]/log-viewer:size-6'
              onClick={onRefresh}
            >
              <RefreshCw
                className={cn(refreshing && 'motion-safe:animate-spin')}
                aria-hidden='true'
              />
            </TooltipTrigger>
            <TooltipContent>{refreshLabel}</TooltipContent>
          </Tooltip>
        </div>
        <div className='ml-auto flex flex-wrap items-center justify-end gap-1'>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger
              render={(
                <Button
                  variant='ghost'
                  className='text-xs text-muted-foreground aria-expanded:bg-accent'
                />
              )}
              disabled={busy}
              aria-label={'Cloud log time range, ' + cloudLogRangeLabels[range]}
            >
              {cloudLogRangeLabels[range]}
              <ChevronDown aria-hidden='true' />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end'>
              <DropdownMenuRadioGroup value={range}>
                {Object.entries(cloudLogRangeLabels).map(([value, label]) => (
                  <DropdownMenuRadioItem
                    key={value}
                    value={value}
                    onClick={() => {
                      if (value !== range) {
                        onChangeViewer({
                          kind: 'range',
                          range: value as CloudLogRange
                        })
                      }
                    }}
                    closeOnClick
                  >{label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <LogControls
            following={following}
            paused={paused}
            wrapLines={wrapLines}
            showTimeline={showTimeline}
            traceGrouping={traceGrouping}
            sourceDisplay={sourceDisplay}
            busy={busy}
            canClear={lines.length > 0}
            clearShortcutEnabled={shortcutsEnabled}
            onFollow={interval ? undefined : toggleFollow}
            onWrap={() => onChangeViewer({
              kind: 'wrapLines',
              enabled: !wrapLines
            })}
            onToggleTimeline={() => onChangeViewer({
              kind: 'showTimeline',
              enabled: !showTimeline
            })}
            onSourceDisplay={(display) => onChangeViewer({
              kind: 'sourceDisplay',
              display
            })}
            onClear={() => {
              setScrolledUp(false)
              onClear()
            }}
          />
        </div>
      </div>
      {showTimeline && timeline && (
        <LogTimeline
          source={{
            counts: timeline.counts,
            cached: timeline.cached,
            loading: timeline.loading,
            error: timelineError === error ? undefined : timelineError,
            interval,
            viewedTime: currentTime,
            loadingInterval,
            onLoadInterval
          }}
        />
      )}
      {error && (
        <p
          className='notice m-2 max-h-32 overflow-auto whitespace-pre-line'
          role='alert'
        >{error}</p>
      )}
      {loadError && loadError !== error && (
        <p
          className='notice m-2 max-h-32 overflow-auto whitespace-pre-line'
          role='alert'
        >{loadError}</p>
      )}
      <LogViewer
        key={interval && `${interval.start}:${interval.end}`}
        lines={lines}
        retainedLines={snapshot?.entries}
        following={following}
        shortcutsEnabled={shortcutsEnabled}
        followRequest={followRequest}
        scrolledUp={scrolledUp}
        onScrolledUpChange={setScrolledUp}
        onViewedTimeChange={showTimeline && !interval ? setViewedTime : undefined}
        onUnderfill={canFillInterval ? fillInterval : undefined}
        olderAction={canLoadOlder
          ? {
            label: olderLabel,
            disabled: !!loadingOlder || loadingInterval || busy,
            loading: !!loadingOlder,
            onLoad: () => onLoadOlder()
          }
          : undefined}
        refreshAction={{
          label: 'Refresh logs',
          disabled: busy || loading || loadingInterval,
          loading: loading || loadingInterval,
          onLoad: onRefreshLogs
        }}
        emptyMessage={emptyMessage}
        onLoadHistory={canLoadOlder && !busy && !loadingInterval && !historyError
          ? (direction) => {
            if (direction === 'older') {
              onLoadOlder()
            }
          }
          : undefined}
        sourceDisplay={sourceDisplay}
        summaryFields={summaryFields}
        wrapLines={wrapLines}
        showTimeline={false}
        groupByTrace={traceGrouping?.enabled}
      />
    </section>
  )
}
