import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

import type { LogSummaryFields } from './cloud-logging'
import type { HistoryDirection, LogHistory } from './log-history'
import type { LogEntry, LogSourceDisplay } from './log-types'

import { createTooltipHandle, Tooltip, TooltipContent } from '@/components/ui/tooltip'

import { atLogBottom, type PendingLogReveal, revealInspectedLogs } from './log-reveal'
import { type ExpandedLog, type LogDetailsUpdate, LogRow } from './log-row'

const LOG_ROW_HEIGHT = 32

interface OlderLogsAction {
  label: string
  disabled: boolean
  onLoad: () => void
}

interface LogViewerProps {
  lines: LogEntry[]
  retainedLines?: LogEntry[]
  history?: LogHistory | null
  followRequest?: number
  scrolledUp?: boolean
  onScrolledUpChange?: (scrolledUp: boolean) => void
  onLoadHistory?: (direction: HistoryDirection) => void
  olderAction?: OlderLogsAction
  emptyMessage?: string
  following: boolean
  wrapLines: boolean
  sourceDisplay: LogSourceDisplay
  summaryFields?: LogSummaryFields
}

export function LogViewer({
  lines, retainedLines = lines, history = null, followRequest = 0, scrolledUp = false, onScrolledUpChange, onLoadHistory, olderAction, emptyMessage,
  following, wrapLines, sourceDisplay, summaryFields
}: LogViewerProps) {
  const [sourceTooltip] = useState(() => createTooltipHandle<string>())
  const [expanded, setExpanded] = useState(() => new Map<number, ExpandedLog>())
  const [olderReveal, setOlderReveal] = useState<number>()
  const olderRow = olderReveal === followRequest ? olderAction : undefined
  // Keep the expansion state of filtered-out lines until they age out of the log history.
  if (expanded.size) {
    const retained = new Set(retainedLines.map((line) => line.id))
    for (const line of lines) {
      retained.add(line.id)
    }

    if ([...expanded.keys()].some((id) => !retained.has(id))) {
      setExpanded(new Map([...expanded].filter(([id]) => retained.has(id))))
    }
  }

  const viewport = useRef<HTMLDivElement>(null)
  const previousTop = useRef(0)
  const intent = useRef<HistoryDirection | 'drag' | null>(null)
  const movingUp = useRef(false)
  const browsing = history !== null && !history.live
  const scrollingToLatest = useRef(false)
  const previousFollowRequest = useRef(followRequest)

  const pendingReveals = useRef(new Map<number, PendingLogReveal>())

  const measuredWrapLines = useRef(wrapLines)
  const getItemKey = useCallback((index: number) => lines[index].id, [lines])

  const updateDetails = useCallback((lineId: number, update: LogDetailsUpdate) => {
    setExpanded((current) => {
      const entry = current.get(lineId)
      const details = update(entry)
      if (details === entry) {
        return current
      }

      const next = new Map(current)
      if (details) {
        next.set(lineId, details)
      } else {
        next.delete(lineId)
      }

      return next
    })
  }, [])

  const openDetails = useCallback((lineId: number, details: ExpandedLog, reveal: () => void) => {
    pendingReveals.current.set(lineId, {
      request: details.request,
      reveal
    })

    updateDetails(lineId, () => details)
  }, [updateDetails])

  // eslint-disable-next-line react-hooks/incompatible-library -- The virtualizer stays local to this component and Vite uses the standard React transform.
  const list = useVirtualizer<HTMLDivElement, HTMLElement>({
    count: lines.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => LOG_ROW_HEIGHT,
    paddingStart: olderRow ? LOG_ROW_HEIGHT : 0,
    overscan: 12,
    getItemKey,
    anchorTo: 'end',
    // Measure expanding JSON rows outside WebKit's current resize delivery.
    useAnimationFrameWithResizeObserver: true,
  })

  const isScrolling = list.isScrolling

  // Follow the same state as the toolbar. Expanded entries can stay open
  // offscreen, and the virtualizer owns the target during a smooth scroll.
  const followLatest = useEffectEvent(() => {
    const element = viewport.current
    if (following && !movingUp.current && !scrollingToLatest.current && element && !atLogBottom(element)) {
      list.scrollToEnd()
    }
  })

  const hasLines = lines.length > 0
  useLayoutEffect(() => {
    const element = viewport.current
    if (!element || !following) {
      return
    }

    // Resizing a split can move the bottom without changing the visible row range.
    const observer = new ResizeObserver(() => followLatest())
    observer.observe(element)
    return () => observer.disconnect()
  }, [following, hasLines])

  useLayoutEffect(() => {
    // WebKit can finish a smooth scroll at the old end after a live append.
    // User input clears this flag before interrupting the animation.
    if (!isScrolling && scrollingToLatest.current) {
      scrollingToLatest.current = false
      followLatest()
    }
  }, [isScrolling])

  useLayoutEffect(() => {
    // A wrapped row can get its first measurement halfway through a scroll.
    // Only compensate for height changes entirely above the visible area.
    list.shouldAdjustScrollPositionOnItemSizeChange = (row, _delta, viewer) => row.end <= (viewer.scrollOffset ?? 0)
  }, [list])

  useLayoutEffect(() => {
    if (isScrolling || measuredWrapLines.current === wrapLines) {
      return
    }

    measuredWrapLines.current = wrapLines
    list.measure()
    // Measure mounted rows again because the observer only reports sizes that changed.
    viewport.current?.querySelectorAll<HTMLElement>('.log-item').forEach(list.measureElement)
  }, [isScrolling, list, wrapLines])

  useLayoutEffect(() => {
    const element = viewport.current
    const requested = previousFollowRequest.current !== followRequest
    previousFollowRequest.current = followRequest
    if (!element || browsing || scrolledUp) {
      scrollingToLatest.current = false
    } else if (requested) {
      intent.current = null
      if (!atLogBottom(element)) {
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        scrollingToLatest.current = !reduced
        list.scrollToEnd({ behavior: reduced ? 'auto' : 'smooth' })
      }
    } else {
      followLatest()
    }

    movingUp.current = false
    // Virtualizer corrections after a prepend or a filter change are not
    // user requests to page in the opposite direction.
    previousTop.current = element?.scrollTop ?? 0
    if (browsing || !element) {
      intent.current = null
    }
  }, [following, followRequest, lines, wrapLines, sourceDisplay, summaryFields?.paths, scrolledUp, browsing, list])

  function navigate(element: HTMLDivElement, direction: HistoryDirection, newScroll = false) {
    if (direction === 'older' && olderAction) {
      if (element.scrollTop <= 1) {
        if (newScroll && olderRow && !olderRow.disabled) {
          onLoadHistory?.('older')
        } else {
          setOlderReveal(followRequest)
          onScrolledUpChange?.(true)
        }
      }

      return
    }

    if (!onLoadHistory) {
      return
    }

    const remaining = element.scrollHeight - element.clientHeight - element.scrollTop
    const threshold = Math.min(256, element.clientHeight / 3)
    if (direction === 'older') {
      if (element.scrollTop <= threshold && (!browsing || history.older.size)) {
        onLoadHistory('older')
      }

      return
    }

    if (!browsing || remaining > threshold) {
      return
    }

    const hasArrivals = (retainedLines.at(-1)?.id ?? -1) > history.liveId
    if (history.newer.size || hasArrivals || atLogBottom(element)) {
      onLoadHistory('newer')
    }
  }

  function interruptFollowScroll(element: HTMLDivElement) {
    if (scrollingToLatest.current) {
      scrollingToLatest.current = false
      list.cancelScroll()
      // WebKit can continue its native animation after the virtualizer lets go.
      element.scrollTo({
        top: element.scrollTop,
        behavior: 'instant'
      })

      if (!atLogBottom(element)) {
        onScrolledUpChange?.(true)
      }
    }
  }

  function startScroll(element: HTMLDivElement, direction: HistoryDirection) {
    interruptFollowScroll(element)
    intent.current = direction
    // Block a live append between the first wheel/key event and the actual scroll.
    movingUp.current = direction === 'older' && element.scrollHeight > element.clientHeight
    navigate(element, direction, true)
  }

  useLayoutEffect(() => {
    revealInspectedLogs(pendingReveals.current, expanded)
  }, [expanded])

  // A filter can hide every row temporarily. Keep inspection state alive.
  const empty = !hasLines && emptyMessage ? <p className='log-empty'>{emptyMessage}</p> : null
  if (!hasLines && !olderAction) {
    return empty
  }

  return (
    <div
      className={hasLines ? 'log-viewport' : 'log-viewport flex flex-col'}
      data-wrap-lines={wrapLines}
      data-source-display={sourceDisplay}
      ref={viewport}
      tabIndex={0}
      aria-label='Log output'
      onScroll={(event) => {
        const element = event.currentTarget
        const previous = previousTop.current
        previousTop.current = element.scrollTop
        movingUp.current = false
        if (scrollingToLatest.current) {
          scrollingToLatest.current = !atLogBottom(element)
          return
        }

        if (element.scrollTop === previous) {
          return
        }

        const direction = element.scrollTop < previous ? 'older' : 'newer'
        const away = !atLogBottom(element)
        if (!browsing && away !== scrolledUp && (!away || direction === 'older')) {
          onScrolledUpChange?.(away)
        }

        if ((direction === 'older' && olderAction) || intent.current === direction || intent.current === 'drag') {
          navigate(element, direction)
        }
      }}
      onPointerDown={(event) => {
        interruptFollowScroll(event.currentTarget)
        intent.current = 'drag'
      }}
      onPointerUp={() => {
        intent.current = null
      }}
      onWheel={(event) => {
        // A short preview can fit entirely in the viewport and never scroll.
        if (event.deltaY !== 0) {
          startScroll(event.currentTarget, event.deltaY < 0 ? 'older' : 'newer')
        }
      }}
      onKeyDown={(event) => {
        if (['Home', 'PageUp', 'ArrowUp'].includes(event.key)) {
          startScroll(event.currentTarget, 'older')
        } else if (['End', 'PageDown', 'ArrowDown'].includes(event.key)) {
          startScroll(event.currentTarget, 'newer')
        }
      }}
    >
      <div
        className='log-rows shrink-0'
        style={{ height: list.getTotalSize() }}
      >
        {olderRow && (
          <button
            type='button'
            className='log-row absolute inset-x-0 top-0 h-8 cursor-pointer text-left text-muted-foreground focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default'
            disabled={olderRow.disabled}
            onClick={olderRow.onLoad}
          >
            <span className='col-span-full truncate'>{olderRow.label}</span>
          </button>
        )}
        {list.getVirtualItems().map((row) => {
          const line = lines[row.index]
          return (
            <LogRow
              key={row.key}
              line={line}
              index={row.index}
              offset={row.start}
              measure={list.measureElement}
              sourceDisplay={sourceDisplay}
              sourceTooltip={sourceTooltip}
              details={expanded.get(line.id)}
              summaryFields={summaryFields}
              onOpenDetails={openDetails}
              onUpdateDetails={updateDetails}
            />
          )
        })}
      </div>
      {empty}
      {sourceDisplay === 'icon' && (
        <Tooltip handle={sourceTooltip}>
          {({ payload }) => (
            <TooltipContent
              side='right'
              sideOffset={6}
              className='block max-w-[min(24rem,var(--available-width,100vw))] font-mono wrap-anywhere'
            >{payload}</TooltipContent>
          )}
        </Tooltip>
      )}
    </div>
  )
}
