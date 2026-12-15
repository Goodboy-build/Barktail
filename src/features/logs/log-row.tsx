import { memo, useCallback, useId, useLayoutEffect, useRef } from 'react'
import Anser from 'anser'
import { Check, ChevronRight, Clipboard, ClipboardX, FileText } from 'lucide-react'
import { TooltipTrigger, type TooltipHandle } from '@/components/ui/tooltip'
import { CloudLogDetails } from './cloud-log-details'
import { severityClass, type CloudLogDetailsState, type CloudLogFieldChange } from './cloud-logging'
import { LogText } from './log-text'
import type { LogLine, LogSourceDisplay } from './log-types'
import { useClipboardCopy } from './use-clipboard-copy'

const ENTRANCE_WINDOW_MS = 150
const timestampFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hourCycle: 'h23',
})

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

interface CopyLogLineProps {
  text: string
}

function CopyLogLine({ text }: CopyLogLineProps) {
  const { copy, status } = useClipboardCopy(2000)
  const Icon = status === 'copied' ? Check : status === 'failed' ? ClipboardX : Clipboard
  const feedback = status === 'copied' ? 'Line copied to clipboard' : status === 'failed' ? 'Could not copy line' : ''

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

interface LogRowProps {
  line: LogLine
  index: number
  offset: number
  measure: (element: HTMLElement | null) => void
  sourceDisplay: LogSourceDisplay
  sourceTooltip: TooltipHandle<string>
  details?: CloudLogDetailsState
  onChangeFields: (change: CloudLogFieldChange) => void
  onToggleDetails: (line: LogLine, offset: number) => void
}

export const LogRow = memo(function LogRow({ line, index, offset, measure, sourceDisplay, sourceTooltip, details, onChangeFields, onToggleDetails }: LogRowProps) {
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

  // Sticky descendants need the expanded item's scroll offset in layout.
  const positionStyle = expanded ? { marginTop: offset, zIndex: 1 } : { transform: `translateY(${offset}px)` }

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
        onClick={entry ? () => onToggleDetails(line, offset) : undefined}
      >
        {sourceDisplay === 'text' && (
          <span
            className='log-source'
            title={line.source}
          >{line.source}</span>
        )}
        {sourceDisplay === 'icon' && (
          <TooltipTrigger
            render={<span
              role='img'
              tabIndex={0}
            />}
            handle={sourceTooltip}
            payload={line.source}
            delay={300}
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
          {entry ? (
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
              <LogText text={entry.message} />
            </>
          ) : <LogText
            text={line.text}
            highlightLevel
          />}
        </span>
        <CopyLogLine text={line.text} />
      </div>
      {details && <CloudLogDetails
        id={detailsId}
        line={line}
        details={details}
        onChangeFields={onChangeFields}
      />}
    </div>
  )
})
