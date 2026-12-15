import { type Ref, useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { ChevronDown, Search, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { createTooltipHandle, Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

interface LogSourcePickerProps {
  fileCount: number
  matchingFiles: string[]
  visibleFileCount: number
  disabledFiles: ReadonlySet<string>
  query: string
  busy: boolean
  triggerRef: Ref<HTMLButtonElement>
  onQueryChange: (query: string) => void
  onToggle: (name: string) => void
  onChange: (files: string[], enabled: boolean) => void
}

export function LogSourcePicker({
  fileCount,
  matchingFiles,
  visibleFileCount,
  disabledFiles,
  query,
  busy,
  triggerRef,
  onQueryChange,
  onToggle,
  onChange,
}: LogSourcePickerProps) {
  const searchInput = useRef<HTMLInputElement>(null)
  const [fileTooltip] = useState(() => createTooltipHandle<string>())
  const hasQuery = query.trim().length > 0
  const canSelect = visibleFileCount < matchingFiles.length
  const canDeselect = visibleFileCount > 0
  const total = fileCount + (fileCount === 1 ? ' file' : ' files')
  const label = !hasQuery && visibleFileCount === fileCount
    ? 'Watching ' + total
    : 'Showing ' + visibleFileCount + ' of ' + total

  return (
    <Popover.Root>
      <Popover.Trigger
        ref={triggerRef}
        render={(
          <Button
            variant='ghost'
            className='h-auto min-h-8 min-w-0 shrink gap-2 px-2 py-1 text-left text-xs whitespace-normal @max-[14rem]/log-viewer:gap-1 @max-[14rem]/log-viewer:px-1'
          />
        )}
      >
        <span
          aria-hidden='true'
          className={visibleFileCount > 0 ? 'status-dot live' : 'status-dot'}
        />
        <span className='wrap-anywhere'>{label}</span>
        <ChevronDown
          aria-hidden='true'
          className='size-3.5 text-muted-foreground @max-[14rem]/log-viewer:hidden'
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          align='start'
          sideOffset={6}
          className='z-20'
        >
          <Popover.Popup
            initialFocus={searchInput}
            className='popover-surface flex max-h-80 w-72 flex-col rounded-lg border border-border bg-card p-1.5 shadow-xl shadow-black/60'
          >
            <Popover.Title className='shrink-0 px-2 py-1 text-xs font-medium text-muted-foreground'>Visible log files</Popover.Title>
            <div className='relative m-1 shrink-0'>
              <Input
                ref={searchInput}
                type='search'
                aria-label='Search log files'
                placeholder='Search files or use *'
                autoComplete='off'
                spellCheck={false}
                value={query}
                onValueChange={onQueryChange}
                className='block px-8 text-xs [&::-webkit-search-cancel-button]:hidden'
              />
              <Search
                aria-hidden='true'
                className='pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground'
              />
              {query && (
                <Button
                  variant='ghost'
                  size='icon'
                  aria-label='Clear file search'
                  className='absolute end-1 top-1/2 size-6 -translate-y-1/2 text-muted-foreground [&_svg]:size-3.5'
                  onClick={() => {
                    onQueryChange('')
                    searchInput.current?.focus()
                  }}
                >
                  <X aria-hidden='true' />
                </Button>
              )}
            </div>
            <div className='flex shrink-0 gap-1 border-b border-border p-1'>
              <Button
                variant='ghost'
                className='h-7 px-2 text-xs'
                disabled={busy || !canSelect}
                onClick={() => onChange(matchingFiles, true)}
              >
                {hasQuery ? 'Select matches' : 'Select all'}
              </Button>
              <Button
                variant='ghost'
                className='h-7 px-2 text-xs'
                disabled={busy || !canDeselect}
                onClick={() => onChange(matchingFiles, false)}
              >
                {hasQuery ? 'Deselect matches' : 'Deselect all'}
              </Button>
            </div>
            <div className='min-h-0 overflow-y-auto pt-1'>
              {matchingFiles.length === 0 && (
                <p
                  role='status'
                  className='px-2 py-2 text-xs text-muted-foreground'
                >No matching files</p>
              )}
              {matchingFiles.map((file) => (
                <TooltipTrigger
                  key={file}
                  handle={fileTooltip}
                  payload={file}
                  render={<label />}
                  className='flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-accent'
                >
                  <Checkbox
                    disabled={busy}
                    checked={!disabledFiles.has(file)}
                    onCheckedChange={() => onToggle(file)}
                  />
                  <span
                    data-log-file-name=''
                    className='min-w-0 truncate font-mono text-xs'
                  >{file}</span>
                </TooltipTrigger>
              ))}
            </div>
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
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
