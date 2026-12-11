import { memo, useCallback, useLayoutEffect, useRef } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import Anser from 'anser'
import type { LogLine } from './log-types'

const levelPattern = /\b(?:FATAL|ERROR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/i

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

export function LogViewer({ lines, follow, wrapLines }: { lines: LogLine[], follow: boolean, wrapLines: boolean }) {
  const viewport = useRef<HTMLDivElement>(null)
  const getItemKey = useCallback((index: number) => lines[index].id, [lines])
  // eslint-disable-next-line react-hooks/incompatible-library -- The virtualizer stays local to this component and Vite uses the standard React transform.
  const list = useVirtualizer({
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
    if (follow) list.scrollToEnd()
  }, [follow, lines, list, wrapLines])

  return (
    <div className='log-viewport' data-wrap-lines={wrapLines} ref={viewport} tabIndex={0} aria-label='Log output'>
      <div className='log-rows' style={{ height: list.getTotalSize() }}>
        {list.getVirtualItems().map((row) => {
          const line = lines[row.index]
          return (
            <div
              className='log-row'
              key={row.key}
              data-index={row.index}
              ref={list.measureElement}
              style={{ transform: 'translateY(' + row.start + 'px)' }}
            >
              <span className='log-source' title={line.source}>{line.source}</span>
              <span className='log-message'><LogText text={line.text} /></span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
