import { Fragment, memo, useContext, useId } from 'react'
import { Files, FileText } from 'lucide-react'

import type { SummaryFieldPreview } from './cloud-logging'
import type { LogSourceDisplay } from './log-types'
import type { CloudHttpRequest } from '@/lib/bindings'

import { type DropdownMenuHandle, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, type TooltipHandle, TooltipTrigger } from '@/components/ui/tooltip'

import { LogSearchPattern, LogSearchText } from './log-search-text'
import { LogText } from './log-text'
import { parseLogTimestamp } from './log-timestamp'

const USER_AGENT_MAX_LENGTH = 39
const clockOptions = {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3,
  hourCycle: 'h23'
} satisfies Intl.DateTimeFormatOptions

const timeFormat = new Intl.DateTimeFormat(undefined, clockOptions)
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  ...clockOptions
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

interface LogSourceProps {
  sources: string[]
  display: LogSourceDisplay
  tooltip: TooltipHandle<string>
}

export function LogSource({ sources, display, tooltip }: LogSourceProps) {
  if (display === 'hidden') {
    return null
  }

  if (display === 'text') {
    return (
      <span
        className='log-source'
        title={sources.join(', ')}
      >
        {sources.map((source, index) => (
          <Fragment key={source}>
            {index > 0 && ', '}
            <LogSearchText text={source} />
          </Fragment>
        ))}
      </span>
    )
  }

  const multiple = sources.length > 1
  const Icon = multiple ? Files : FileText
  return (
    <TooltipTrigger
      render={(
        <span
          role='img'
          tabIndex={0}
        />
      )}
      handle={tooltip}
      payload={sources.join('\n')}
      aria-label={multiple ? `${sources.length} log sources` : sources[0]}
      className='flex size-5 items-center justify-start rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring'
    >
      <Icon
        aria-hidden='true'
        className='size-3.5'
      />
    </TooltipTrigger>
  )
}

interface LogTimestampProps {
  timestamp: string
  showDate?: boolean
}

export function logTimestampDisplay(timestamp: string, showDate?: boolean) {
  const { milliseconds } = parseLogTimestamp(timestamp)
  if (Number.isNaN(milliseconds)) {
    return { label: timestamp }
  }

  return {
    label: (showDate ? dateTimeFormat : timeFormat).format(milliseconds),
    iso: new Date(milliseconds).toISOString()
  }
}

export const LogTimestamp = memo(function LogTimestamp({ timestamp, showDate }: LogTimestampProps) {
  const { label, iso } = logTimestampDisplay(timestamp, showDate)
  if (!iso) {
    return <span className='text-muted-foreground'><LogSearchText text={label} /></span>
  }

  return (
    <time
      className='whitespace-nowrap text-muted-foreground'
      dateTime={iso}
      title={timestamp}
    >
      <LogSearchText text={label} />
    </time>
  )
})

interface HttpRequestSummaryProps {
  request: CloudHttpRequest
  message?: string
}

interface HttpUserAgentProps {
  value: string
}

export function previewHttpUserAgent(value: string) {
  const prefixLimit = USER_AGENT_MAX_LENGTH * 2
  const characters = Array.from(value.slice(0, prefixLimit))
  if (value.length <= prefixLimit && characters.length <= USER_AGENT_MAX_LENGTH) {
    return value
  }

  return characters.slice(0, USER_AGENT_MAX_LENGTH - 1).join('') + '…'
}

function HttpUserAgent({ value }: HttpUserAgentProps) {
  const preview = previewHttpUserAgent(value)
  if (preview === value) {
    return <span className='text-muted-foreground'><LogSearchText text={value} />{' '}</span>
  }

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={<span tabIndex={0} />}
          className='rounded-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring'
        ><LogSearchText text={preview} /></TooltipTrigger>
        <TooltipContent className='block max-h-[min(16rem,var(--available-height,100vh))] max-w-[min(32rem,var(--available-width,100vw))] overflow-auto font-mono wrap-anywhere whitespace-pre-wrap'>
          {value}
        </TooltipContent>
      </Tooltip>
      {' '}
    </>
  )
}

export function HttpRequestSummary({ request, message }: HttpRequestSummaryProps) {
  const { method, status, userAgent, url } = request

  return (
    <>
      {method && (
        <>
          <span className={'log-badge ' + (methodColors[method.toUpperCase()] ?? 'bg-(--debug)/20 text-(--debug)')}>
            <LogSearchText text={method} />
          </span>
          {' '}
        </>
      )}
      {status !== undefined && (
        <>
          <span className={statusColors[Math.floor(status / 100)] ?? 'text-muted-foreground'}>
            <LogSearchText text={String(status)} />
          </span>
          {' '}
        </>
      )}
      {userAgent && <HttpUserAgent value={userAgent} />}
      {message && <LogText text={message} />}
      {url && (message
        ? (
          <span className='text-muted-foreground [&_.log-link:not(:hover)]:text-inherit'>
            {' · '}
            <LogText text={url} />
          </span>
        )
        : <LogText text={url} />)}
    </>
  )
}

interface LogSummaryBadgesProps {
  preview: SummaryFieldPreview[]
  menu: DropdownMenuHandle<SummaryFieldPreview>
}

export function LogSummaryBadges({ preview, menu }: LogSummaryBadgesProps) {
  const summaryId = useId()

  return preview.map((field, fieldIndex) => {
    const { key, label, value, timestamp } = field
    const id = `${summaryId}-summary-${fieldIndex}`
    const { milliseconds } = parseLogTimestamp(timestamp)
    const provenance = Number.isFinite(milliseconds) ? dateTimeFormat.format(milliseconds) : timestamp
    return (
      <Fragment key={key}>
        <DropdownMenuTrigger
          id={id}
          handle={menu}
          payload={field}
          aria-label={`Summary field ${label}, ${value}`}
          className='log-badge cursor-pointer bg-(--live)/20 text-left hover:bg-(--live)/30 focus-visible:outline-2 focus-visible:outline-ring aria-expanded:bg-(--live)/30'
          title={provenance ? `${label} · ${provenance}` : label}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
            menu.open(id)
          }}
        ><LogSearchText text={value} /></DropdownMenuTrigger>
        {' '}
      </Fragment>
    )
  })
}

interface LogTraceBadgeProps {
  trace: string
}

export function LogTraceBadge({ trace }: LogTraceBadgeProps) {
  const pattern = useContext(LogSearchPattern)
  const matched = pattern && trace.search(pattern) >= 0
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={(
            <span
              role='img'
              tabIndex={0}
            />
          )}
          aria-label={`Trace ${trace}`}
          className={matched
            ? 'cursor-help rounded-sm text-(--debug) focus-visible:outline-2 focus-visible:outline-ring'
            : 'inline-flex h-[18px] w-[30px] cursor-help items-center justify-center rounded-full border border-(--debug)/35 bg-(--debug)/25 align-middle text-foreground focus-visible:outline-2 focus-visible:outline-ring'}
          onClick={(event) => event.stopPropagation()}
        >
          {matched
            ? <LogSearchText text={trace} />
            : (
              <span
                aria-hidden='true'
                className='grid w-3 gap-px'
              >
                <span className='h-px w-2 rounded-full bg-current' />
                <span className='ml-auto h-px w-2 rounded-full bg-current' />
                <span className='h-px w-2 rounded-full bg-current' />
                <span className='ml-auto h-px w-1.5 rounded-full bg-current' />
              </span>
            )}
        </TooltipTrigger>
        <TooltipContent className='block max-w-[min(32rem,var(--available-width,100vw))] font-mono wrap-anywhere'>
          {trace}
        </TooltipContent>
      </Tooltip>
      {' '}
    </>
  )
}
