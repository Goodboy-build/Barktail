import { memo, useMemo } from 'react'
import { ChevronRight } from 'lucide-react'

import type { LogSummaryFields, SummaryFieldPreview } from './cloud-logging'
import type { LogTraceGroup } from './log-trace-groups'
import type { LogSourceDisplay } from './log-types'
import type { DropdownMenuHandle } from '@/components/ui/dropdown-menu'
import type { TooltipHandle } from '@/components/ui/tooltip'

import { cn } from '@/lib/utils'

import { severityClass } from './cloud-logging'
import { HttpRequestSummary, LogSourceIcon, LogSummaryBadges, LogTimestamp, LogTraceBadge } from './log-row-summary'
import { LogSearchText } from './log-search-text'
import { LogText } from './log-text'
import { traceSummary, traceSummaryFields } from './log-trace-groups'

interface LogTraceRowProps {
  group: LogTraceGroup
  index: number
  offset: number
  measure: (element: HTMLElement | null) => void
  expanded: boolean
  sourceDisplay: LogSourceDisplay
  sourceTooltip: TooltipHandle<string>
  currentSearchMatch?: boolean
  summaryMenu: DropdownMenuHandle<SummaryFieldPreview>
  summaryFields?: LogSummaryFields
  onToggle: (id: number) => void
}

export const LogTraceRow = memo(function LogTraceRow({ group, index, offset, measure, expanded, sourceDisplay, sourceTooltip, currentSearchMatch, summaryMenu, summaryFields, onToggle }: LogTraceRowProps) {
  const { id, trace, entries } = group
  const { firstTimestamp, endTimestamp, showEndDate, severity, httpRequest, message } = traceSummary(entries)
  const sources = sourceDisplay === 'icon' ? [...new Set(entries.map(({ source }) => source))] : undefined
  const paths = summaryFields?.paths
  const preview = useMemo(() => paths?.length ? traceSummaryFields(entries, paths) : [], [entries, paths])

  return (
    <div
      className='log-item'
      data-index={index}
      data-current-search-match={currentSearchMatch ? '' : undefined}
      ref={measure}
      style={{ transform: `translateY(${offset}px)` }}
    >
      <div
        className='log-row cursor-pointer bg-card/60'
        onClick={() => onToggle(id)}
      >
        {sources && (
          <LogSourceIcon
            sources={sources}
            tooltip={sourceTooltip}
          />
        )}
        <span className={cn('log-message', !sources && 'col-span-full')}>
          <button
            type='button'
            className='mr-0.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm align-middle text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring'
            aria-label={`Trace group, ${entries.length} events`}
            aria-expanded={expanded}
          >
            <ChevronRight
              className={cn('size-3 motion-safe:transition-transform', expanded && 'rotate-90')}
              aria-hidden='true'
            />
          </button>
          {firstTimestamp && <LogTimestamp
            timestamp={firstTimestamp}
            showDate
          />}
          {firstTimestamp && endTimestamp && (
            <>
              {'–'}
              <LogTimestamp
                timestamp={endTimestamp}
                showDate={showEndDate}
              />
            </>
          )}
          {firstTimestamp && ' '}
          {severity && <span className={severityClass(severity)}><LogSearchText text={severity} />{' '}</span>}
          <LogSummaryBadges
            preview={preview}
            menu={summaryMenu}
          />
          <LogTraceBadge trace={trace} />
          {httpRequest
            ? <HttpRequestSummary request={httpRequest} />
            : message && <LogText text={message} />}
          {' '}
          <span className='whitespace-nowrap text-muted-foreground'><LogSearchText text={`· ${entries.length} events`} /></span>
        </span>
      </div>
    </div>
  )
})
