import { memo, useCallback, useId } from 'react'
import Anser from 'anser'
import { Check, ChevronRight, Clipboard, ClipboardX } from 'lucide-react'
import { CloudLogDetails } from './cloud-log-details'
import { severityClass, type CloudLogInspection } from './cloud-logging'
import { LogText } from './log-text'
import type { LogLine } from './log-types'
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
  expanded: boolean
  inspection?: CloudLogInspection
  onToggleDetails: (line: LogLine) => void
}

export const LogRow = memo(function LogRow({ line, index, offset, measure, expanded, inspection, onToggleDetails }: LogRowProps) {
  const entry = line.cloudEntry
  const receivedAt = line.receivedAt
  const measureRow = useCallback((element: HTMLElement | null) => {
    measure(element)
    if (element && receivedAt !== undefined && performance.now() - receivedAt < ENTRANCE_WINDOW_MS) {
      element.dataset.entering = ''
    }
  }, [measure, receivedAt])
  const detailsId = useId()

  return (
    <div
      className='log-item'
      data-index={index}
      ref={measureRow}
      style={{ transform: 'translateY(' + offset + 'px)' }}
    >
      <div
        className={entry ? 'log-row cursor-pointer' : 'log-row'}
        data-expanded={expanded ? '' : undefined}
        onClick={entry ? () => onToggleDetails(line) : undefined}
      >
        <span
          className='log-source'
          title={line.source}
        >{line.source}</span>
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
      {expanded && <CloudLogDetails
        id={detailsId}
        line={line}
        inspection={inspection}
      />}
    </div>
  )
})
