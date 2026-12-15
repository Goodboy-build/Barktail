import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'

import type { LogLine, LogSourceDisplay } from './log-types'

import { createTooltipHandle, Tooltip, TooltipContent } from '@/components/ui/tooltip'

import { type PendingLogReveal, revealInspectedLogs } from './log-reveal'
import { type ExpandedLog, type LogDetailsUpdate, LogRow } from './log-row'

interface LogViewerProps {
  lines: LogLine[]
  firstRetainedLineId: number
  follow: boolean
  wrapLines: boolean
  sourceDisplay: LogSourceDisplay
}

export function LogViewer({ lines, firstRetainedLineId, follow, wrapLines, sourceDisplay }: LogViewerProps) {
  const [sourceTooltip] = useState(() => createTooltipHandle<string>())
  const [expanded, setExpanded] = useState(() => new Map<number, ExpandedLog>())
  // Keep the expansion state of filtered-out lines until they age out of the log history.
  if ([...expanded.keys()].some((id) => id < firstRetainedLineId)) {
    setExpanded(new Map([...expanded].filter(([id]) => id >= firstRetainedLineId)))
  }

  const hasExpandedLine = expanded.size > 0 && lines.some((line) => expanded.has(line.id))
  const viewport = useRef<HTMLDivElement>(null)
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
    estimateSize: () => 32,
    overscan: 12,
    getItemKey,
    anchorTo: 'end',
    // Measure expanding JSON rows outside WebKit's current resize delivery.
    useAnimationFrameWithResizeObserver: true,
  })

  const isScrolling = list.isScrolling

  useLayoutEffect(() => {
    if (isScrolling || measuredWrapLines.current === wrapLines) {
      return
    }

    measuredWrapLines.current = wrapLines
    list.measure()
    // Measure mounted rows again because the observer only reports sizes that changed.
    viewport.current?.querySelectorAll<HTMLElement>('.log-item').forEach(list.measureElement)
  }, [isScrolling, list, wrapLines])

  // Expansion only controls whether to follow the next stream or viewer update.
  const followLatest = useEffectEvent(() => {
    if (follow && lines.length > 0 && !hasExpandedLine) {
      list.scrollToEnd()
    }
  })

  useLayoutEffect(() => {
    followLatest()
  }, [follow, lines, wrapLines, sourceDisplay])

  useLayoutEffect(() => {
    revealInspectedLogs(pendingReveals.current, expanded)
  }, [expanded])

  // A filter can hide every row temporarily. Keep inspection state alive.
  if (lines.length === 0) {
    return null
  }

  return (
    <div
      className='log-viewport'
      data-wrap-lines={wrapLines}
      data-source-display={sourceDisplay}
      ref={viewport}
      tabIndex={0}
      aria-label='Log output'
    >
      <div
        className='log-rows'
        style={{ height: list.getTotalSize() }}
      >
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
              onOpenDetails={openDetails}
              onUpdateDetails={updateDetails}
            />
          )
        })}
      </div>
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
