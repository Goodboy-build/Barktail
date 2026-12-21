import { useState } from 'react'
import { ChevronDown, Info, RefreshCw } from 'lucide-react'

import type { LogSummaryFields } from './cloud-logging'
import type { CloudConnection, CloudProjectSelection } from '@/features/projects/cloud-projects'
import type { CloudLogRange, ViewerChange, ViewerDefaults } from '@/lib/bindings'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { LogControls } from './log-controls'
import { LogViewer } from './log-viewer'

const rangeLabels = {
  day: 'Last 24 hours',
  week: 'Last 7 days',
  fortnight: 'Last 14 days',
  month: 'Last 30 days'
} satisfies Record<CloudLogRange, string>

interface CloudProjectLogsProps {
  selection: CloudProjectSelection
  connection: CloudConnection
  busy: boolean
  filter?: string
  viewer: ViewerDefaults
  clearShortcutEnabled: boolean
  summaryFields: LogSummaryFields
  onRefresh: () => void
  onChangeRange: (range: CloudLogRange) => void
  onChangeViewer: (change: Exclude<ViewerChange, { kind: 'files' }>) => void
  onClear: () => void
  onLoadOlder: () => void
  onReturnToLive: () => void
}

export function CloudProjectLogs({ selection, connection, busy, filter, viewer, clearShortcutEnabled, summaryFields, onRefresh, onChangeRange, onChangeViewer, onClear, onLoadOlder, onReturnToLive }: CloudProjectLogsProps) {
  const { projectId, viewName, range, loading, snapshot, mode, streaming, cached, liveMessage, history, loadingOlder, historyError } = selection
  const lines = history?.snapshot.entries ?? snapshot?.entries ?? []
  const [scrolledUp, setScrolledUp] = useState(false)
  const [followRequest, setFollowRequest] = useState(0)
  const { follow, wrapLines, sourceDisplay } = viewer
  const error = selection.error || (connection.kind === 'offline' ? connection.message : '')
  const refreshLabel = error ? 'Retry Cloud logs' : 'Refresh Cloud logs'
  const paused = scrolledUp || history !== undefined
  const canLoadOlder = mode !== 'offline' && Boolean(history ? history.older : selection.older)
  let emptyMessage: string | undefined
  if (!error && !loading) {
    emptyMessage = viewName ? 'Waiting for entries that match this view.' : 'Waiting for Cloud logs.'
  }

  let olderLabel = historyError ? 'Retry loading older logs' : 'Load older logs'
  if (loadingOlder) {
    olderLabel = 'Loading older logs…'
  }

  let status = 'Connecting to live tail…'
  if (error) {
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
                  disabled={loading || busy}
                  focusableWhenDisabled
                />
              )}
              aria-label={refreshLabel}
              className='text-muted-foreground aria-disabled:opacity-50 @max-[14rem]/log-viewer:size-6'
              onClick={onRefresh}
            >
              <RefreshCw
                className={cn(loading && 'motion-safe:animate-spin')}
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
              aria-label={'Cloud log time range, ' + rangeLabels[range]}
            >
              {rangeLabels[range]}
              <ChevronDown aria-hidden='true' />
            </DropdownMenuTrigger>
            <DropdownMenuContent align='end'>
              <DropdownMenuRadioGroup value={range}>
                {Object.entries(rangeLabels).map(([value, label]) => (
                  <DropdownMenuRadioItem
                    key={value}
                    value={value}
                    onClick={() => onChangeRange(value as CloudLogRange)}
                    closeOnClick
                  >{label}</DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <LogControls
            following={follow && !paused}
            paused={paused}
            wrapLines={wrapLines}
            sourceDisplay={sourceDisplay}
            busy={busy}
            canClear={lines.length > 0}
            clearShortcutEnabled={clearShortcutEnabled}
            onFollow={toggleFollow}
            onWrap={() => onChangeViewer({
              kind: 'wrapLines',
              enabled: !wrapLines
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
      {error && (
        <p
          className='notice m-2 max-h-32 overflow-auto whitespace-pre-line'
          role='alert'
        >{error}</p>
      )}
      {historyError && (
        <p
          className='notice m-2 max-h-32 overflow-auto whitespace-pre-line'
          role='alert'
        >{historyError}</p>
      )}
      <LogViewer
        lines={lines}
        retainedLines={snapshot?.entries}
        following={follow && !paused}
        followRequest={followRequest}
        scrolledUp={scrolledUp}
        onScrolledUpChange={setScrolledUp}
        olderAction={canLoadOlder
          ? {
            label: olderLabel,
            disabled: !!loadingOlder || busy,
            onLoad: onLoadOlder
          }
          : undefined}
        emptyMessage={emptyMessage}
        onLoadHistory={canLoadOlder && !busy && !historyError
          ? (direction) => {
            if (direction === 'older') {
              onLoadOlder()
            }
          }
          : undefined}
        sourceDisplay={sourceDisplay}
        summaryFields={summaryFields}
        wrapLines={wrapLines}
      />
    </section>
  )
}
