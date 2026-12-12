import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { invoke } from '@tauri-apps/api/core'
import type { CloudLogDetail, CloudLogInspection } from './cloud-logging'
import { LogRow } from './log-row'
import type { LogLine } from './log-types'

interface LogViewerProps {
  lines: LogLine[]
  follow: boolean
  wrapLines: boolean
}

export function LogViewer({ lines, follow, wrapLines }: LogViewerProps) {
  const [expanded, setExpanded] = useState<{ line: LogLine, inspection?: CloudLogInspection } | null>(null)
  const selectedLine = expanded?.line
  const inspection = expanded?.inspection
  const hasExpandedLine = selectedLine !== undefined && lines.some((line) => line.id === selectedLine.id)
  const viewport = useRef<HTMLDivElement>(null)
  const getItemKey = useCallback((index: number) => lines[index].id, [lines])
  const toggleDetails = useCallback((line: LogLine) => {
    setExpanded((current) => current?.line.id === line.id ? null : { line })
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
  }, [follow, hasExpandedLine, lines, list, wrapLines])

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
    const panel = viewport.current?.querySelector('.log-details')
    if (!panel) {
      return
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    panel.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' })
  }, [selectedLine, inspection])

  return (
    <div
      className='log-viewport'
      data-wrap-lines={wrapLines}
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
          const isExpanded = line.id === selectedLine?.id
          return (
            <LogRow
              key={row.key}
              line={line}
              index={row.index}
              offset={row.start}
              measure={list.measureElement}
              expanded={isExpanded}
              inspection={isExpanded ? inspection : undefined}
              onToggleDetails={toggleDetails}
            />
          )
        })}
      </div>
    </div>
  )
}
