import { useMemo, useRef, useState } from 'react'
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual'

import { Checkbox } from '@/components/ui/checkbox'
import { createTooltipHandle, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

interface LogSourceListProps {
  files: string[]
  selectedFiles: ReadonlySet<string> | null
  selectedOnly: boolean
  busy: boolean
  onToggle: (name: string) => void
  onEmptySelection: () => void
}

const rowHeight = 32

export function LogSourceList({ files: matches, selectedFiles, selectedOnly, busy, onToggle, onEmptySelection }: LogSourceListProps) {
  const files = useMemo(() => selectedOnly && selectedFiles
    ? matches.filter((file) => selectedFiles.has(file))
    : matches, [matches, selectedFiles, selectedOnly])

  const viewport = useRef<HTMLDivElement>(null)
  const [fileTooltip] = useState(() => createTooltipHandle<string>())
  const [focusedFile, setFocusedFile] = useState<string | null>(null)
  const focusedIndex = focusedFile === null ? -1 : files.indexOf(focusedFile)
  const neighbor = useRef<HTMLSpanElement>(null)
  const neighborIndex = focusedIndex === files.length - 1 ? focusedIndex - 1 : focusedIndex + 1

  // eslint-disable-next-line react-hooks/incompatible-library -- The virtualizer stays local to this component and Vite uses the standard React transform.
  const list = useVirtualizer({
    count: files.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => rowHeight,
    initialRect: {
      width: 0,
      height: rowHeight * 7
    },
    overscan: 4,
    rangeExtractor(range) {
      const visible = defaultRangeExtractor(range)
      if (focusedIndex < 0) {
        return visible
      }

      // Scrolling away must keep the focused checkbox and both Tab targets mounted.
      const indexes = new Set(visible)
      for (let index = focusedIndex - 1; index <= focusedIndex + 1; index++) {
        if (index >= 0 && index < files.length) {
          indexes.add(index)
        }
      }

      return [...indexes].sort((a, b) => a - b)
    },
  })

  if (files.length === 0) {
    return (
      <p
        role='status'
        className='mt-1 px-2 py-2 text-xs text-muted-foreground'
      >{selectedOnly ? 'No selected files to show' : 'No matching files'}</p>
    )
  }

  return (
    <div
      ref={viewport}
      className='min-h-0 overflow-y-auto pt-1'
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocusedFile(null)
        }
      }}
    >
      <ul
        role='list'
        className='relative'
        style={{ height: list.getTotalSize() }}
      >
        {list.getVirtualItems().map((row) => {
          const file = files[row.index]
          return (
            <li
              key={file}
              aria-posinset={row.index + 1}
              aria-setsize={files.length}
              className='absolute inset-x-0'
              style={{
                top: row.start,
                height: row.size
              }}
            >
              <TooltipTrigger
                handle={fileTooltip}
                payload={file}
                render={<label />}
                className='flex h-full cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-accent'
              >
                <Checkbox
                  ref={row.index === neighborIndex ? neighbor : undefined}
                  disabled={busy}
                  checked={!selectedFiles || selectedFiles.has(file)}
                  onFocus={() => setFocusedFile(file)}
                  onCheckedChange={() => {
                    // The focused row will disappear from a selected-only list.
                    if (selectedOnly && focusedFile === file) {
                      if (neighbor.current) {
                        neighbor.current.focus()
                      } else {
                        onEmptySelection()
                      }
                    }

                    onToggle(file)
                  }}
                />
                <span
                  data-log-file-name=''
                  className='min-w-0 truncate font-mono text-xs'
                >{file}</span>
              </TooltipTrigger>
            </li>
          )
        })}
      </ul>
      <Tooltip
        handle={fileTooltip}
        onOpenChange={(open, { trigger, cancel }) => {
          if (open) {
            const fileName = trigger?.querySelector('[data-log-file-name]')
            if (!fileName || fileName.scrollWidth <= fileName.clientWidth) {
              cancel()
              if (fileTooltip.isOpen) {
                fileTooltip.close()
              }
            }
          }
        }}
      >
        {({ payload }) => (
          <TooltipContent
            side='right'
            sideOffset={8}
            className='block max-w-[min(24rem,var(--available-width,100vw))] font-mono wrap-anywhere'
          >
            {payload}
          </TooltipContent>
        )}
      </Tooltip>
    </div>
  )
}
