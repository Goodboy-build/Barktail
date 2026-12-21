import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Check, ChevronRight, Clipboard, ClipboardX } from 'lucide-react'

import type { SummaryFieldPreview } from './cloud-logging'
import type { LogEntry, LogSourceDisplay } from './log-types'
import type { LogValueFilter } from './log-value-filter'
import type { DropdownMenuHandle } from '@/components/ui/dropdown-menu'
import type { TooltipHandle } from '@/components/ui/tooltip'

import { cn } from '@/lib/utils'

import { CloudLogDetails } from './cloud-log-details'
import { type CloudLogDetail, type CloudLogDetailsState, type CloudLogFieldChange, type CloudLogInspection, type LogSummaryFields, previewSummaryFields, severityClass } from './cloud-logging'
import { getLogHeaderScrollOffset } from './log-reveal'
import { HttpRequestSummary, LogSourceIcon, LogSummaryBadges, LogTimestamp, LogTraceBadge } from './log-row-summary'
import { LogSearchText } from './log-search-text'
import { LogText, plainLogText } from './log-text'
import { useClipboardCopy } from './use-clipboard-copy'

const ENTRANCE_WINDOW_MS = 150

interface CopyLogLineProps {
  text: string
}

function CopyLogLine({ text }: CopyLogLineProps) {
  const { copy, status } = useClipboardCopy(2000)
  let Icon = Clipboard
  let feedback = ''
  if (status === 'copied') {
    Icon = Check
    feedback = 'Line copied to clipboard'
  } else if (status === 'failed') {
    Icon = ClipboardX
    feedback = 'Could not copy line'
  }

  return (
    <button
      type='button'
      className='log-copy'
      aria-label='Copy log line'
      aria-disabled={status === 'copying'}
      title={feedback || 'Copy log line'}
      onClick={(event) => {
        event.stopPropagation()
        void copy(plainLogText(text))
      }}
    >
      <Icon
        aria-hidden='true'
        className='size-3.5'
      />
      <span
        className='sr-only'
        role='status'
      >{feedback}</span>
    </button>
  )
}

export type ExpandedLog = CloudLogDetailsState & { request: symbol }
export type LogDetailsUpdate = (details: ExpandedLog | undefined) => ExpandedLog | undefined

interface LogRowProps {
  line: LogEntry
  index: number
  offset: number
  measure: (element: HTMLElement | null) => void
  sourceDisplay: LogSourceDisplay
  sourceTooltip: TooltipHandle<string>
  summaryMenu: DropdownMenuHandle<SummaryFieldPreview>
  showDate?: boolean
  traceChild?: boolean
  currentSearchMatch?: boolean
  details?: ExpandedLog
  summaryFields?: LogSummaryFields
  onOpenDetails: (lineId: number, details: ExpandedLog, reveal: () => void) => void
  onUpdateDetails: (lineId: number, update: LogDetailsUpdate) => void
  onFilterValue: (filter: LogValueFilter) => void
}

export const LogRow = memo(function LogRow({ line, index, offset, measure, sourceDisplay, sourceTooltip, summaryMenu, showDate, traceChild, currentSearchMatch, details, summaryFields, onOpenDetails, onUpdateDetails, onFilterValue }: LogRowProps) {
  const entry = line.cloudEntry
  const expanded = details !== undefined
  const row = useRef<HTMLDivElement>(null)
  const receivedAt = line.receivedAt
  const measureRow = useCallback((element: HTMLElement | null) => {
    measure(element)
    if (element && receivedAt !== undefined && performance.now() - receivedAt < ENTRANCE_WINDOW_MS) {
      element.dataset.entering = ''
    }
  }, [measure, receivedAt])

  const detailsId = useId()
  const paths = summaryFields?.paths
  const preview = useMemo(() => entry && paths?.length ? previewSummaryFields(line.text, paths) : [], [entry, line.text, paths])

  useLayoutEffect(() => {
    const header = row.current
    const item = header?.parentElement
    if (!expanded || !header || !item) {
      return
    }

    const updateHeaderHeight = () => {
      item.style.setProperty('--log-row-height', `${header.getBoundingClientRect().height}px`)
    }

    updateHeaderHeight()
    const observer = new ResizeObserver(updateHeaderHeight)
    observer.observe(header, { box: 'border-box' })
    return () => {
      observer.disconnect()
      item.style.removeProperty('--log-row-height')
    }
  }, [expanded])

  function revealDetails() {
    const header = row.current
    const scroller = header?.closest('.log-viewport')
    if (!header || !scroller) {
      return
    }

    const distance = getLogHeaderScrollOffset(header.getBoundingClientRect(), scroller.getBoundingClientRect())
    if (distance === 0) {
      return
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    scroller.scrollBy({
      top: distance,
      behavior: reducedMotion ? 'auto' : 'smooth',
    })
  }

  function toggleDetails() {
    if (expanded) {
      const scroller = row.current?.closest('.log-viewport')
      if (scroller && scroller.scrollTop > offset) {
        scroller.scrollTop = offset
      }

      onUpdateDetails(line.id, () => undefined)
      return
    }

    const request = Symbol()
    onOpenDetails(line.id, {
      request,
      expandAll: false,
      toggledFields: new Set<string>(),
    }, revealDetails)

    function finish(inspection: CloudLogInspection) {
      onUpdateDetails(line.id, (current) => current?.request === request
        ? {
          ...current,
          inspection
        }
        : current)
    }

    void invoke<CloudLogDetail>('inspect_cloud_log', { text: line.text }).then(
      (detail) => finish({ detail }),
      (error: unknown) => finish({ error: String(error) }),
    )
  }

  function changeFields(change: CloudLogFieldChange) {
    if (change.kind === 'collapseAll') {
      const header = row.current
      const scroller = header?.closest('.log-viewport')
      const actions = header?.parentElement?.querySelector('.log-json-actions')
      const tree = actions?.nextElementSibling
      if (scroller && actions && tree) {
        // Bring the root back into view before the tree shrinks.
        const distance = actions.getBoundingClientRect().top - tree.getBoundingClientRect().top
        scroller.scrollTop -= Math.max(0, distance)
      }
    }

    onUpdateDetails(line.id, (current) => {
      if (!current) {
        return current
      }

      if (change.kind !== 'toggleField') {
        return {
          ...current,
          expandAll: change.kind === 'expandAll',
          toggledFields: new Set<string>()
        }
      }

      const toggledFields = new Set(current.toggledFields)
      if (!toggledFields.delete(change.path)) {
        toggledFields.add(change.path)
      }

      return {
        ...current,
        toggledFields
      }
    })
  }

  // Sticky descendants need the expanded item's scroll offset in layout.
  const positionStyle = expanded
    ? {
      marginTop: offset,
      zIndex: 1
    }
    : { transform: `translateY(${offset}px)` }

  return (
    <div
      className='log-item'
      data-index={index}
      data-current-search-match={currentSearchMatch ? '' : undefined}
      ref={measureRow}
      style={positionStyle}
    >
      <div
        className={entry ? 'log-row cursor-pointer' : 'log-row'}
        data-expanded={expanded ? '' : undefined}
        ref={expanded ? row : undefined}
        onClick={entry ? toggleDetails : undefined}
      >
        {sourceDisplay === 'text' && (
          <span
            className='log-source'
            title={line.source}
          ><LogSearchText text={line.source} /></span>
        )}
        {sourceDisplay === 'icon' && (
          <LogSourceIcon
            sources={[line.source]}
            tooltip={sourceTooltip}
          />
        )}
        <span className={cn('log-message', traceChild && 'border-s-2 border-border ps-2')}>
          {entry
            ? (
              <>
                <button
                  type='button'
                  className='mr-0.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm align-middle text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring'
                  aria-label={'Log entry details for ' + line.source}
                  aria-expanded={expanded}
                  aria-controls={expanded ? detailsId : undefined}
                >
                  <ChevronRight
                    className={'size-3 motion-safe:transition-transform' + (expanded ? ' rotate-90' : '')}
                    aria-hidden='true'
                  />
                </button>
                {entry.timestamp && (
                  <>
                    <LogTimestamp
                      timestamp={entry.timestamp}
                      showDate={showDate}
                    />
                    {' '}
                  </>
                )}
                {entry.severity && <span className={severityClass(entry.severity)}><LogSearchText text={entry.severity} />{' '}</span>}
                <LogSummaryBadges
                  preview={preview}
                  menu={summaryMenu}
                />
                {entry.trace && <LogTraceBadge trace={entry.trace} />}
                {entry.httpRequest
                  ? <HttpRequestSummary request={entry.httpRequest} />
                  : <LogText text={entry.message} />}
              </>
            )
            : <LogText
              text={line.text}
              highlightLevel
            />}
        </span>
        <CopyLogLine text={line.text} />
      </div>
      {details && <CloudLogDetails
        id={detailsId}
        text={line.text}
        details={details}
        summaryFields={summaryFields}
        onChangeFields={changeFields}
        onFilterValue={onFilterValue}
      />}
    </div>
  )
})
