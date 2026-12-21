import { Fragment, memo, useCallback, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import Anser from 'anser'
import { Check, ChevronRight, Clipboard, ClipboardX, FileText } from 'lucide-react'

import type { LogEntry, LogSourceDisplay } from './log-types'
import type { CloudHttpRequest } from '@/lib/bindings'

import { Tooltip, TooltipContent, type TooltipHandle, TooltipTrigger } from '@/components/ui/tooltip'

import { CloudLogDetails } from './cloud-log-details'
import { type CloudLogDetail, type CloudLogDetailsState, type CloudLogFieldChange, type CloudLogInspection, type LogSummaryFields, previewSummaryFields, severityClass } from './cloud-logging'
import { getLogHeaderScrollOffset } from './log-reveal'
import { LogText } from './log-text'
import { useClipboardCopy } from './use-clipboard-copy'

const ENTRANCE_WINDOW_MS = 150
const USER_AGENT_MAX_LENGTH = 39
const timestampFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hourCycle: 'h23',
})

const methodColors: Partial<Record<string, string>> = {
  GET: 'bg-(--live)/20 text-(--live)',
  HEAD: 'bg-(--live)/20 text-(--live)',
  PUT: 'bg-(--warning)/20 text-(--warning)',
  PATCH: 'bg-(--warning)/20 text-(--warning)',
  DELETE: 'bg-(--error)/20 text-(--error)',
}

const statusColors: Partial<Record<number, string>> = {
  2: 'text-(--live)',
  3: 'text-(--debug)',
  4: 'text-(--warning)',
  5: 'text-(--error)',
}

interface LogTimestampProps {
  timestamp: string
}

const LogTimestamp = memo(function LogTimestamp({ timestamp }: LogTimestampProps) {
  const date = new Date(timestamp.trim())
  if (Number.isNaN(date.getTime())) {
    return <span className='text-muted-foreground'>{timestamp}{' '}</span>
  }

  return (
    <>
      <time
        className='whitespace-nowrap text-muted-foreground'
        dateTime={date.toISOString()}
        title={timestamp}
      >
        {timestampFormat.format(date)}
      </time>
      {' '}
    </>
  )
})

interface HttpRequestSummaryProps {
  request: CloudHttpRequest
}

interface HttpUserAgentProps {
  value: string
}

function HttpUserAgent({ value }: HttpUserAgentProps) {
  const prefixLimit = USER_AGENT_MAX_LENGTH * 2
  const characters = Array.from(value.slice(0, prefixLimit))
  if (value.length <= prefixLimit && characters.length <= USER_AGENT_MAX_LENGTH) {
    return <span className='text-muted-foreground'>{value}{' '}</span>
  }

  const preview = characters.slice(0, USER_AGENT_MAX_LENGTH - 1).join('') + '…'
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={<span tabIndex={0} />}
          className='rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring'
        >{preview}</TooltipTrigger>
        <TooltipContent className='block max-h-[min(16rem,var(--available-height,100vh))] max-w-[min(32rem,var(--available-width,100vw))] overflow-auto font-mono wrap-anywhere whitespace-pre-wrap'>
          {value}
        </TooltipContent>
      </Tooltip>
      {' '}
    </>
  )
}

function HttpRequestSummary({ request }: HttpRequestSummaryProps) {
  const { method, status, userAgent, url } = request

  return (
    <>
      {method && (
        <>
          <span className={'log-badge ' + (methodColors[method.toUpperCase()] ?? 'bg-(--debug)/20 text-(--debug)')}>{method}</span>
          {' '}
        </>
      )}
      {status !== undefined && (
        <>
          <span className={statusColors[Math.floor(status / 100)] ?? 'text-muted-foreground'}>{status}</span>
          {' '}
        </>
      )}
      {userAgent && <HttpUserAgent value={userAgent} />}
      {url && <LogText text={url} />}
    </>
  )
}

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
        void copy(text.includes('\x1b') ? Anser.ansiToText(text, { hyperlinks: true }) : text)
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
  details?: ExpandedLog
  summaryFields?: LogSummaryFields
  onOpenDetails: (lineId: number, details: ExpandedLog, reveal: () => void) => void
  onUpdateDetails: (lineId: number, update: LogDetailsUpdate) => void
}

export const LogRow = memo(function LogRow({ line, index, offset, measure, sourceDisplay, sourceTooltip, details, summaryFields, onOpenDetails, onUpdateDetails }: LogRowProps) {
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
          >{line.source}</span>
        )}
        {sourceDisplay === 'icon' && (
          <TooltipTrigger
            render={(
              <span
                role='img'
                tabIndex={0}
              />
            )}
            handle={sourceTooltip}
            payload={line.source}
            aria-label={line.source}
            className='flex size-5 items-center justify-start rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring'
          >
            <FileText
              aria-hidden='true'
              className='size-3.5'
            />
          </TooltipTrigger>
        )}
        <span className='log-message'>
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
                {entry.timestamp && <LogTimestamp timestamp={entry.timestamp} />}
                {entry.severity && <span className={severityClass(entry.severity)}>{entry.severity}{' '}</span>}
                {preview.map(({ key, label, value }) => (
                  <Fragment key={key}>
                    <span
                      className='log-badge bg-(--live)/20'
                      title={label}
                    >{value}</span>
                    {' '}
                  </Fragment>
                ))}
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
      />}
    </div>
  )
})
