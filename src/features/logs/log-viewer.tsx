import { useCallback, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useHotkeys } from 'react-hotkeys-hook'
import { useVirtualizer } from '@tanstack/react-virtual'
import { RefreshCw, X } from 'lucide-react'

import type { LogSummaryFields, SummaryFieldPreview } from './cloud-logging'
import type { HistoryDirection, LogHistory } from './log-history'
import type { LogEntry, LogSourceDisplay } from './log-types'

import { Button } from '@/components/ui/button'
import { createDropdownMenuHandle, DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { createTooltipHandle, Tooltip, TooltipContent } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { formatLogFieldPath } from './cloud-logging'
import { atLogBottom, getLogHeaderScrollOffset, getLogMatchScrollOffset, type PendingLogReveal, revealInspectedLogs, viewedLogTime } from './log-reveal'
import { type ExpandedLog, type LogDetailsUpdate, LogRow } from './log-row'
import { createLogRowSearch, createLogRowSearchText, nextLogRowMatch } from './log-row-search'
import { LogSearchBar } from './log-search-bar'
import { createLogSearchPattern, LogSearchPattern } from './log-search-text'
import { LogTimeline } from './log-timeline'
import { expandTraceGroups, groupTraceEntries, logRowKey } from './log-trace-groups'
import { LogTraceRow } from './log-trace-row'
import { createLogValueMatcher, type LogValueFilter } from './log-value-filter'
import { LogValueMenuItems } from './log-value-menu-items'
import { useClipboardCopy } from './use-clipboard-copy'

const LOG_ROW_HEIGHT = 32
const findShortcut = navigator.userAgent.includes('Macintosh') ? 'Meta+F' : 'Control+F'

interface LogEdgeAction {
  label: string
  loadingLabel?: string
  disabled: boolean
  loading: boolean
  onLoad: () => void
}

interface LogEdgeRowProps {
  action: LogEdgeAction
  edge: 'top' | 'bottom'
  onClick: () => void
}

function LogEdgeRow({ action, edge, onClick }: LogEdgeRowProps) {
  return (
    <button
      type='button'
      className={cn(
        'log-row h-8 cursor-pointer text-left text-muted-foreground focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default',
        edge === 'top' ? 'absolute inset-x-0 top-0' : 'sticky left-0 shrink-0'
      )}
      disabled={action.disabled}
      aria-busy={action.loading}
      onClick={onClick}
    >
      <span className='col-span-full flex min-w-0 items-center gap-2'>
        <RefreshCw
          className={cn('size-3.5 shrink-0', action.loading && 'motion-safe:animate-spin')}
          aria-hidden='true'
        />
        <span className='truncate'>{action.label}</span>
      </span>
    </button>
  )
}

interface LogViewerProps {
  lines: LogEntry[]
  retainedLines?: LogEntry[]
  history?: LogHistory | null
  followRequest?: number
  scrolledUp?: boolean
  onScrolledUpChange?: (scrolledUp: boolean) => void
  onViewedTimeChange?: (viewedTime: number | null) => void
  onLoadHistory?: (direction: HistoryDirection) => void
  olderAction?: LogEdgeAction
  newerAction?: LogEdgeAction
  refreshAction?: LogEdgeAction
  onUnderfill?: (missingHeight: number) => void
  emptyMessage?: string
  following: boolean
  shortcutsEnabled: boolean
  wrapLines: boolean
  showTimeline: boolean
  groupByTrace?: boolean
  sourceDisplay: LogSourceDisplay
  summaryFields?: LogSummaryFields
  valueFilterControl?: {
    value?: LogValueFilter
    onChange: (value: LogValueFilter | undefined) => void
  }
}

export function LogViewer({
  lines: sourceLines, retainedLines = sourceLines, history = null, followRequest = 0, scrolledUp = false, onScrolledUpChange, onViewedTimeChange, onLoadHistory, olderAction, emptyMessage,
  newerAction, refreshAction, onUnderfill, following, shortcutsEnabled, wrapLines, showTimeline, groupByTrace, sourceDisplay, summaryFields, valueFilterControl
}: LogViewerProps) {
  const [sourceTooltip] = useState(() => createTooltipHandle<string>())
  const [summaryMenu] = useState(() => createDropdownMenuHandle<SummaryFieldPreview>())
  const { copy, status: copyStatus } = useClipboardCopy(2000)
  const [localFilter, setLocalFilter] = useState<LogValueFilter>()
  const valueFilter = valueFilterControl ? valueFilterControl.value : localFilter
  const setValueFilter = valueFilterControl?.onChange ?? setLocalFilter
  const matchesValue = useMemo(() => valueFilter && createLogValueMatcher(valueFilter), [valueFilter])
  const lines = useMemo(() => matchesValue ? sourceLines.filter(matchesValue) : sourceLines, [matchesValue, sourceLines])
  const hasLines = lines.length > 0
  const filteredOut = valueFilter !== undefined && !hasLines && sourceLines.length > 0
  const [expanded, setExpanded] = useState(() => new Map<number, ExpandedLog>())
  const [expandedTraces, setExpandedTraces] = useState(() => new Set<number>())
  const [olderReveal, setOlderReveal] = useState<number>()
  const [keepHistoryStart, setKeepHistoryStart] = useState<number>()
  const [refreshState, setRefreshState] = useState<'offered' | 'loading'>()
  const bottomAction = newerAction ?? refreshAction
  if ((refreshState === 'loading' && !bottomAction?.loading) || (refreshState === 'offered' && bottomAction?.loading)) {
    setRefreshState(undefined)
  }

  const olderRow = filteredOut || olderReveal === followRequest ? olderAction : undefined
  const showRefreshRow = Boolean(refreshState && bottomAction)
  const showOutput = hasLines || filteredOut || olderAction !== undefined || bottomAction !== undefined || onUnderfill !== undefined
  const showingHistoryStart = keepHistoryStart === followRequest
  // Keep the expansion state of filtered-out lines until they age out of the log history.
  if (expanded.size || expandedTraces.size) {
    const retained = new Set(retainedLines.map((line) => line.id))
    for (const line of sourceLines) {
      retained.add(line.id)
    }

    if ([...expanded.keys()].some((id) => !retained.has(id))) {
      setExpanded(new Map([...expanded].filter(([id]) => retained.has(id))))
    }

    if ([...expandedTraces].some((id) => !retained.has(id))) {
      setExpandedTraces(new Set([...expandedTraces].filter((id) => retained.has(id))))
    }
  }

  const groupedRows = useMemo(() => groupByTrace ? groupTraceEntries(lines) : lines, [groupByTrace, lines])
  const viewport = useRef<HTMLDivElement>(null)
  const keepRefreshAtBottom = useRef(false)
  const previousTop = useRef(0)
  const intent = useRef<HistoryDirection | 'drag' | null>(null)
  const movingUp = useRef(false)
  const browsing = history !== null && !history.live
  const scrollingToLatest = useRef(false)
  const previousFollowRequest = useRef(followRequest)

  const pendingReveals = useRef(new Map<number, PendingLogReveal>())

  const measuredWrapLines = useRef(wrapLines)

  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchTarget, setSearchTarget] = useState<{ key: string | number } | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const scrolledSearchTarget = useRef<typeof searchTarget>(null)
  const revealedSearchMatch = useRef<{ target: NonNullable<typeof searchTarget>, source: HTMLElement | null }>(null)
  const pattern = useMemo(() => searchOpen ? createLogSearchPattern(searchQuery) : undefined, [searchOpen, searchQuery])
  const summaryPaths = summaryFields?.paths
  const showSource = sourceDisplay === 'text'
  const getRowText = useMemo(() => searchOpen
    ? createLogRowSearchText({
      showSource,
      showDate: groupByTrace,
      summaryPaths
    })
    : undefined, [searchOpen, showSource, groupByTrace, summaryPaths])

  const searchRows = useMemo(() => pattern && getRowText && createLogRowSearch(pattern, getRowText), [pattern, getRowText])

  const matches = useMemo(() => searchRows?.(groupedRows, expandedTraces) ?? [], [searchRows, groupedRows, expandedTraces])
  const currentMatch = searchTarget ? matches.findIndex(({ row }) => logRowKey(row) === searchTarget.key) : -1
  const selectedMatch = matches[currentMatch]
  const searchGroup = selectedMatch?.group?.id
  const { rows, children } = useMemo(() => groupByTrace && (expandedTraces.size || searchGroup !== undefined)
    ? expandTraceGroups(groupedRows, expandedTraces, searchGroup)
    : {
      rows: groupedRows,
      children: undefined
    }, [groupByTrace, groupedRows, expandedTraces, searchGroup])

  const getItemKey = useCallback((index: number) => logRowKey(rows[index]), [rows])
  const currentSearchRow = selectedMatch ? rows.indexOf(selectedMatch.row) : -1
  const currentSearchTarget = currentSearchRow >= 0 ? searchTarget : null

  function closeSearch() {
    setSearchOpen(false)
    setSearchTarget(null)
    const target = previousFocus.current?.isConnected ? previousFocus.current : viewport.current
    target?.focus({ preventScroll: true })
  }

  const shortcutOptions = {
    enableOnFormTags: true,
    ignoreEventWhen: (event: KeyboardEvent) => event.defaultPrevented || event.isComposing || event.repeat,
    preventDefault: true,
    useKey: true
  }

  useHotkeys('mod+f', () => {
    if (searchOpen) {
      searchInput.current?.focus({ preventScroll: true })
      searchInput.current?.select()
    } else {
      const focused = document.activeElement
      previousFocus.current = focused instanceof HTMLElement && focused !== document.body ? focused : null
      setSearchOpen(true)
    }
  }, {
    ...shortcutOptions,
    enabled: shortcutsEnabled
  })

  useHotkeys('escape', closeSearch, {
    ...shortcutOptions,
    enabled: shortcutsEnabled && searchOpen
  })

  useLayoutEffect(() => {
    if (searchOpen) {
      searchInput.current?.focus({ preventScroll: true })
      searchInput.current?.select()
    }
  }, [searchOpen])

  const changeSearch = (query: string) => {
    setSearchQuery(query)
    setSearchTarget(null)
  }

  const toggleTrace = useCallback((id: number) => {
    const revealedBySearch = id === searchGroup
    if (revealedBySearch) {
      setSearchTarget(null)
    }

    setExpandedTraces((current) => {
      if (revealedBySearch && !current.has(id)) {
        return current
      }

      const next = new Set(current)
      if (!next.delete(id)) {
        next.add(id)
      }

      return next
    })
  }, [searchGroup])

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
    count: rows.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => LOG_ROW_HEIGHT,
    paddingStart: olderRow ? LOG_ROW_HEIGHT : 0,
    paddingEnd: showRefreshRow ? LOG_ROW_HEIGHT : 0,
    overscan: 12,
    getItemKey,
    anchorTo: showingHistoryStart ? 'start' : 'end',
    // Measure expanding JSON rows outside WebKit's current resize delivery.
    useAnimationFrameWithResizeObserver: true,
  })

  const isScrolling = list.isScrolling
  const virtualRows = list.getVirtualItems()
  const rowsHeight = list.getTotalSize() - (showRefreshRow ? LOG_ROW_HEIGHT : 0)
  const fillViewport = useEffectEvent(() => {
    const element = viewport.current
    const contentHeight = rowsHeight - (olderRow ? LOG_ROW_HEIGHT : 0)
    if (element && element.clientHeight > contentHeight + 1) {
      onUnderfill?.(element.clientHeight - contentHeight)
    }
  })

  const reportViewedTime = useCallback(() => {
    onViewedTimeChange?.(viewedLogTime(viewport.current))
  }, [onViewedTimeChange])

  // Follow the same state as the toolbar. Expanded entries can stay open
  // offscreen, and the virtualizer owns the target during a smooth scroll.
  const followLatest = useEffectEvent(() => {
    const element = viewport.current
    if (following && !movingUp.current && !scrollingToLatest.current && element && !atLogBottom(element)) {
      list.scrollToEnd()
    }
  })

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element || (!following && !onViewedTimeChange && !onUnderfill)) {
      return
    }

    // Resizing a split can move the bottom without changing the visible row range.
    const observer = new ResizeObserver(() => {
      followLatest()
      reportViewedTime()
      fillViewport()
    })

    observer.observe(element)
    return () => observer.disconnect()
  }, [following, onUnderfill, onViewedTimeChange, reportViewedTime, showOutput])

  useLayoutEffect(() => {
    fillViewport()
  }, [onUnderfill, rowsHeight, showOutput])

  useLayoutEffect(() => {
    const element = viewport.current
    if (element && (showRefreshRow || keepRefreshAtBottom.current)) {
      element.scrollTop = element.scrollHeight
      previousTop.current = element.scrollTop
    }

    if (!showRefreshRow) {
      keepRefreshAtBottom.current = false
    }
  }, [showRefreshRow])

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
  }, [following, followRequest, rows, wrapLines, sourceDisplay, summaryFields?.paths, scrolledUp, browsing, list])

  // A prepend or filter change can replace the visible rows without a scroll event.
  useLayoutEffect(reportViewedTime, [reportViewedTime, rows, virtualRows])

  function refreshFromBottom() {
    if (bottomAction && !bottomAction.disabled && refreshState === 'offered') {
      keepRefreshAtBottom.current = !newerAction
      viewport.current?.focus({ preventScroll: true })
      setRefreshState('loading')
      bottomAction.onLoad()
    }
  }

  function navigate(element: HTMLDivElement, direction: HistoryDirection, newScroll = false) {
    if (direction === 'older' && olderAction) {
      if (element.scrollTop <= 1) {
        if (newScroll && olderRow && !olderRow.disabled && onLoadHistory) {
          setKeepHistoryStart(undefined)
          onLoadHistory('older')
        } else {
          setOlderReveal(followRequest)
          onScrolledUpChange?.(true)
        }
      }

      return
    }

    if (direction === 'newer' && bottomAction) {
      if (atLogBottom(element)) {
        intent.current = null
        if (bottomAction.loading) {
          return
        }

        if (newScroll && refreshState === 'offered') {
          refreshFromBottom()
        } else if (refreshState === undefined) {
          setRefreshState('offered')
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
    if (direction === 'older') {
      keepRefreshAtBottom.current = false
      if (refreshState === 'offered') {
        setRefreshState(undefined)
      }
    }

    // Block a live append between the first wheel/key event and the actual scroll.
    movingUp.current = direction === 'older' && element.scrollHeight > element.clientHeight
    navigate(element, direction, true)
  }

  function prepareLogJump(element: HTMLDivElement) {
    interruptFollowScroll(element)
    intent.current = null
    setKeepHistoryStart(undefined)
    onScrolledUpChange?.(true)
  }

  function jumpToEntry(index: number) {
    const element = viewport.current
    if (element) {
      prepareLogJump(element)
      list.scrollToIndex(index, { align: 'start' })
      previousTop.current = element.scrollTop
    }
  }

  function moveSearch(direction: -1 | 1) {
    const element = viewport.current
    if (!element) {
      return
    }

    const top = list.getVirtualItemForOffset(element.scrollTop)?.index ?? 0
    const next = nextLogRowMatch(matches, rows, currentMatch, top, direction)
    if (next) {
      prepareLogJump(element)
      setSearchTarget({ key: logRowKey(next.row) })
    }
  }

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) {
      scrolledSearchTarget.current = null
      return
    }

    if (currentSearchTarget === scrolledSearchTarget.current) {
      return
    }

    scrolledSearchTarget.current = currentSearchTarget
    if (currentSearchTarget) {
      // The selected member must be part of the virtual list before scrolling to its index.
      list.scrollToIndex(currentSearchRow, { align: 'start' })
      previousTop.current = element.scrollTop
    }
  }, [currentSearchRow, currentSearchTarget, list])

  useLayoutEffect(() => {
    const revealed = revealedSearchMatch.current
    if (currentSearchTarget === (revealed?.target ?? null)) {
      return
    }

    if (revealed?.source) {
      revealed.source.scrollLeft = 0
    }

    revealedSearchMatch.current = null
    const element = viewport.current
    if (!element || !currentSearchTarget) {
      return
    }

    // The target may mount after the virtualizer scrolls to its row.
    const match = element.querySelector<HTMLElement>('.log-item[data-current-search-match] .log-search-match')
    let bounds = match?.getClientRects()[0]
    if (!match || !bounds) {
      return
    }

    const source = match.closest<HTMLElement>('.log-source')
    if (source) {
      const { left, width } = source.getBoundingClientRect()
      source.scrollLeft += getLogMatchScrollOffset(bounds, left, width)
      bounds = match.getClientRects()[0] ?? bounds
    }

    revealedSearchMatch.current = {
      target: currentSearchTarget,
      source
    }

    const visible = element.getBoundingClientRect()
    element.scrollLeft += getLogMatchScrollOffset(bounds, visible.left, element.clientWidth)
    const top = getLogHeaderScrollOffset(bounds, visible)
    if (top) {
      list.scrollBy(top)
      previousTop.current = element.scrollTop
    }
  })

  useLayoutEffect(() => {
    revealInspectedLogs(pendingReveals.current, expanded)
  }, [expanded])

  // A filter can hide every row temporarily. Keep inspection state alive.
  const emptyText = filteredOut ? 'No loaded entries to show with this filter.' : emptyMessage
  const empty = !hasLines && emptyText ? <p className='log-empty'>{emptyText}</p> : null
  const output = showOutput && (
    <div
      className={hasLines ? 'log-viewport' : 'log-viewport flex flex-col'}
      data-wrap-lines={wrapLines}
      data-source-display={sourceDisplay}
      ref={viewport}
      tabIndex={0}
      aria-label='Log output'
      aria-keyshortcuts={shortcutsEnabled ? findShortcut : undefined}
      onScroll={(event) => {
        reportViewedTime()
        const element = event.currentTarget
        const previous = previousTop.current
        previousTop.current = element.scrollTop
        movingUp.current = false
        if (showingHistoryStart && element.scrollTop > LOG_ROW_HEIGHT) {
          setKeepHistoryStart(undefined)
        }

        if (scrollingToLatest.current) {
          scrollingToLatest.current = !atLogBottom(element)
          return
        }

        if (element.scrollTop === previous) {
          return
        }

        const direction = element.scrollTop < previous ? 'older' : 'newer'
        const away = !atLogBottom(element)
        if (away && direction === 'older' && intent.current === 'drag') {
          keepRefreshAtBottom.current = false
          if (refreshState === 'offered') {
            setRefreshState(undefined)
          }
        }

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
        if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) {
          return
        }

        if (['Home', 'PageUp', 'ArrowUp'].includes(event.key)) {
          startScroll(event.currentTarget, 'older')
        } else if (['End', 'PageDown', 'ArrowDown'].includes(event.key)) {
          startScroll(event.currentTarget, 'newer')
        }
      }}
    >
      <div
        className='log-rows shrink-0'
        style={{ height: rowsHeight }}
      >
        {olderRow && (
          <LogEdgeRow
            action={olderRow}
            edge='top'
            onClick={() => {
              // Keep the new page visible even when it exhausts the cursor and removes this row.
              setKeepHistoryStart(followRequest)
              olderRow.onLoad()
            }}
          />
        )}
        {virtualRows.map((row) => {
          const line = rows[row.index]
          if ('trace' in line) {
            return (
              <LogTraceRow
                key={row.key}
                group={line}
                index={row.index}
                offset={row.start}
                measure={list.measureElement}
                expanded={expandedTraces.has(line.id) || line.id === searchGroup}
                sourceDisplay={sourceDisplay}
                sourceTooltip={sourceTooltip}
                currentSearchMatch={currentSearchRow === row.index}
                summaryMenu={summaryMenu}
                summaryFields={summaryFields}
                onToggle={toggleTrace}
              />
            )
          }

          return (
            <LogRow
              key={row.key}
              line={line}
              index={row.index}
              offset={row.start}
              measure={list.measureElement}
              sourceDisplay={sourceDisplay}
              sourceTooltip={sourceTooltip}
              summaryMenu={summaryMenu}
              showDate={groupByTrace}
              traceChild={children?.has(line.id)}
              currentSearchMatch={currentSearchRow === row.index}
              details={expanded.get(line.id)}
              summaryFields={summaryFields}
              onOpenDetails={openDetails}
              onUpdateDetails={updateDetails}
              onFilterValue={setValueFilter}
            />
          )
        })}
      </div>
      {empty}
      {showRefreshRow && bottomAction && (
        <LogEdgeRow
          action={{
            ...bottomAction,
            label: refreshState === 'loading' ? (bottomAction.loadingLabel ?? 'Refreshing logs…') : bottomAction.label,
            loading: refreshState === 'loading'
          }}
          edge='bottom'
          onClick={refreshFromBottom}
        />
      )}
      {sourceDisplay === 'icon' && (
        <Tooltip handle={sourceTooltip}>
          {({ payload }) => (
            <TooltipContent
              side='right'
              sideOffset={6}
              className='block max-h-[min(16rem,var(--available-height,100vh))] max-w-[min(24rem,var(--available-width,100vw))] overflow-auto font-mono wrap-anywhere whitespace-pre-wrap'
            >{payload}</TooltipContent>
          )}
        </Tooltip>
      )}
    </div>
  )

  const valueFilterLabel = valueFilter && `${formatLogFieldPath(valueFilter.path) || 'Entry JSON'} = ${valueFilter.json}`
  return (
    <>
      <span
        className='sr-only'
        role='status'
      >{copyStatus === 'copied' && 'Value copied to clipboard'}</span>
      {copyStatus === 'failed' && (
        <p
          className='px-3 py-2 text-xs text-(--error)'
          role='alert'
        >Could not copy the value to the clipboard.</p>
      )}
      {searchOpen && (
        <LogSearchBar
          inputRef={searchInput}
          query={searchQuery}
          matchCount={matches.length}
          currentMatch={currentMatch}
          onChange={changeSearch}
          onMove={moveSearch}
          onClose={closeSearch}
        />
      )}
      {valueFilter && (
        <div className='flex items-center gap-2 border-b border-border bg-card ps-3 pe-1 text-xs'>
          <p
            className='min-w-0 flex-1 truncate'
            role='status'
            title={valueFilterLabel}
          >
            {valueFilter.mode === 'show' ? 'Showing' : 'Hiding'}{' '}
            <span className='font-mono'>{valueFilterLabel}</span>
          </p>
          <Button
            variant='ghost'
            size='icon'
            className='size-7 text-muted-foreground'
            aria-label='Clear value filter'
            title='Clear value filter'
            onClick={() => {
              setValueFilter(undefined)
              viewport.current?.focus({ preventScroll: true })
            }}
          >
            <X aria-hidden='true' />
          </Button>
        </div>
      )}
      {showTimeline && (
        <LogTimeline
          source={{
            lines,
            onJump: jumpToEntry
          }}
        />
      )}
      <LogSearchPattern value={pattern}>{output || empty}</LogSearchPattern>
      {summaryFields && (
        <DropdownMenu
          handle={summaryMenu}
          modal={false}
        >
          {({ payload }) => payload && (
            <DropdownMenuContent className='w-max'>
              <LogValueMenuItems
                copying={copyStatus === 'copying'}
                onCopy={() => void copy(payload.copyText)}
                onFilter={(mode) => setValueFilter({
                  mode,
                  path: payload.path,
                  json: payload.json
                })}
              />
              <DropdownMenuItem
                disabled={summaryFields.disabled}
                onClick={() => summaryFields.onChange(payload.path, false)}
              >Remove field from summary line</DropdownMenuItem>
            </DropdownMenuContent>
          )}
        </DropdownMenu>
      )}
    </>
  )
}
