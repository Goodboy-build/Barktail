import { memo, useCallback } from 'react'
import Anser from 'anser'
import { ChevronRight } from 'lucide-react'
import { CloudLogDetails } from './cloud-log-details'
import { severityClass, type CloudLogInspection } from './cloud-logging'
import type { LogLine } from './log-types'

const levelPattern = /\b(?:FATAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/i
const ENTRANCE_WINDOW_MS = 150
const timestampFormat = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hourCycle: 'h23',
})

const LogTimestamp = memo(function LogTimestamp({ timestamp }: { timestamp: string }) {
  const date = new Date(timestamp.trim())
  if (Number.isNaN(date.getTime())) {
    return <span className='text-muted-foreground'>{timestamp}{' '}</span>
  }

  return (
    <>
      <time className='whitespace-nowrap text-muted-foreground' dateTime={date.toISOString()} title={timestamp}>
        {timestampFormat.format(date)}
      </time>
      {' '}
    </>
  )
})

const LogText = memo(function LogText({ text }: { text: string }) {
  if (!text.includes('\x1b')) {
    const level = levelPattern.exec(text)
    if (!level) return text

    const end = level.index + level[0].length
    return (
      <>
        {text.slice(0, level.index)}
        <span className={'level-' + level[0].toLowerCase()}>{level[0]}</span>
        {text.slice(end)}
      </>
    )
  }

  return Anser.ansiToJson(text, { remove_empty: true, hyperlinks: true }).map((part, index) => (
    <span
      key={index}
      style={{
        color: part.fg ? 'rgb(' + part.fg + ')' : undefined,
        backgroundColor: part.bg ? 'rgb(' + part.bg + ')' : undefined,
        fontWeight: part.decorations.includes('bold') ? 700 : undefined,
        fontStyle: part.decorations.includes('italic') ? 'italic' : undefined,
        textDecoration: part.decorations.includes('underline') ? 'underline' : undefined,
      }}
    >
      {part.content}
    </span>
  ))
})

export const LogRow = memo(function LogRow({ line, index, offset, measure, expanded, inspection, onToggleDetails }: {
  line: LogLine
  index: number
  offset: number
  measure: (element: HTMLElement | null) => void
  expanded: boolean
  inspection?: CloudLogInspection
  onToggleDetails: (line: LogLine) => void
}) {
  const entry = line.cloudEntry
  const receivedAt = line.receivedAt
  const measureRow = useCallback((element: HTMLElement | null) => {
    measure(element)
    if (element && receivedAt !== undefined && performance.now() - receivedAt < ENTRANCE_WINDOW_MS) {
      element.dataset.entering = ''
    }
  }, [measure, receivedAt])
  const Row = entry ? 'button' : 'div'
  const detailsId = 'log-details-' + line.id

  return (
    <div
      className='log-item'
      data-index={index}
      ref={measureRow}
      style={{ transform: 'translateY(' + offset + 'px)' }}
    >
      <Row
        className={entry
          ? 'log-row cursor-pointer text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'
          : 'log-row'}
        type={entry ? 'button' : undefined}
        aria-expanded={entry ? expanded : undefined}
        aria-controls={expanded ? detailsId : undefined}
        onClick={entry ? () => onToggleDetails(line) : undefined}
      >
        <span className='log-source' title={line.source}>{line.source}</span>
        <span className='log-message'>
          {entry ? (
            <>
              <ChevronRight className={'mr-1 inline size-3 align-text-bottom text-muted-foreground motion-safe:transition-transform' + (expanded ? ' rotate-90' : '')} aria-hidden='true' />
              {entry.timestamp && <LogTimestamp timestamp={entry.timestamp} />}
              {entry.severity && <span className={severityClass(entry.severity)}>{entry.severity}{' '}</span>}
              {entry.message}
            </>
          ) : <LogText text={line.text} />}
        </span>
      </Row>
      {expanded && <CloudLogDetails id={detailsId} line={line} inspection={inspection} />}
    </div>
  )
})
