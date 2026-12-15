import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { invoke } from '@tauri-apps/api/core'
import { Tooltip, TooltipContent, createTooltipHandle } from '@/components/ui/tooltip'
import type { CloudLogDetail, CloudLogDetailsState, CloudLogFieldChange, CloudLogInspection } from './cloud-logging'
import { LogRow } from './log-row'
import type { LogLine, LogSourceDisplay } from './log-types'

interface LogViewerProps {
  lines: LogLine[]
  follow: boolean
  wrapLines: boolean
  sourceDisplay: LogSourceDisplay
}

export function LogViewer({ lines, follow, wrapLines, sourceDisplay }: LogViewerProps) {
  const [sourceTooltip] = useState(() => createTooltipHandle<string>())
  const [expanded, setExpanded] = useState<(CloudLogDetailsState & { line: LogLine }) | null>(null)
  const selectedLine = expanded?.line
  const inspection = expanded?.inspection
  const hasExpandedLine = selectedLine !== undefined && lines.some((line) => line.id === selectedLine.id)
  const viewport = useRef<HTMLDivElement>(null)
  const getItemKey = useCallback((index: number) => lines[index].id, [lines])
  const toggleDetails = useCallback((line: LogLine, offset: number) => {
    const scroller = viewport.current
    if (selectedLine?.id === line.id && scroller && scroller.scrollTop > offset) {
      scroller.scrollTop = offset
    }
    setExpanded((current) => current?.line.id === line.id ? null : {
      line,
      expandAll: false,
      toggledFields: new Set<string>(),
    })
  }, [selectedLine])
  const changeFields = useCallback((change: CloudLogFieldChange) => {
    if (change.kind === 'collapseAll') {
      const scroller = viewport.current
      const actions = scroller?.querySelector('.log-json-actions')
      const tree = actions?.nextElementSibling
      if (scroller && actions && tree) {
        // Bring the root back into view before the tree shrinks.
        const distance = actions.getBoundingClientRect().top - tree.getBoundingClientRect().top
        scroller.scrollTop -= Math.max(0, distance)
      }
    }
    setExpanded((current) => {
      if (!current) {
        return current
      }
      if (change.kind !== 'toggleField') {
        return { ...current, expandAll: change.kind === 'expandAll', toggledFields: new Set<string>() }
      }
      const toggledFields = new Set(current.toggledFields)
      if (!toggledFields.delete(change.path)) {
        toggledFields.add(change.path)
      }
      return { ...current, toggledFields }
    })
  }, [])
  // eslint-disable-next-line react-hooks/incompatible-library -- The virtualizer stays local to this component and Vite uses the standard React transform.
  const list = useVirtualizer<HTMLDivElement, HTMLElement>({
    count: lines.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => 32,
    overscan: 12,
    getItemKey,
    anchorTo: 'end',
  })

  useLayoutEffect(() => {
    list.measure()
  }, [list, wrapLines])

  useLayoutEffect(() => {
    if (follow && !hasExpandedLine) {
      list.scrollToEnd()
    }
  }, [follow, hasExpandedLine, lines, list, wrapLines, sourceDisplay])

  useEffect(() => {
    if (!selectedLine) {
      return
    }
    let active = true

    function finish(inspection: CloudLogInspection) {
      if (active) {
        setExpanded((current) => current && current.line === selectedLine ? { ...current, inspection } : current)
      }
    }

    void invoke<CloudLogDetail>('inspect_cloud_log', { text: selectedLine.text }).then(
      (detail) => finish({ detail }),
      (error: unknown) => finish({ error: String(error) }),
    )
    return () => {
      active = false
    }
  }, [selectedLine])

  useLayoutEffect(() => {
    if (!selectedLine || !inspection) {
      return
    }
    const scroller = viewport.current
    const toolbar = scroller?.querySelector('.log-row[data-expanded]')
    if (!scroller || !toolbar) {
      return
    }

    const visible = scroller.getBoundingClientRect()
    const top = toolbar.getBoundingClientRect().top
    if (top >= visible.top && top + 32 <= visible.bottom) {
      return
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    scroller.scrollBy({
      top: top < visible.top ? top - visible.top : top + 32 - visible.bottom,
      behavior: reducedMotion ? 'auto' : 'smooth',
    })
  }, [selectedLine, inspection])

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
              details={expanded?.line.id === line.id ? expanded : undefined}
              onChangeFields={changeFields}
              onToggleDetails={toggleDetails}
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
