import { useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

interface LogSourcePickerProps {
  files: string[]
  disabledFiles: ReadonlySet<string>
  busy: boolean
  onChange: (files: string[], enabled: boolean) => void
}

export function LogSourcePicker({ files, disabledFiles, busy, onChange }: LogSourcePickerProps) {
  const [query, setQuery] = useState('')
  const searchInput = useRef<HTMLInputElement>(null)
  const search = query.trim().toLowerCase()
  const matchingFiles = files.filter((file) => file.toLowerCase().includes(search))
  const canSelect = matchingFiles.some((file) => disabledFiles.has(file))
  const canDeselect = matchingFiles.some((file) => !disabledFiles.has(file))
  const count = files.filter((file) => !disabledFiles.has(file)).length
  const label = count === files.length
    ? 'Watching ' + count + (count === 1 ? ' file' : ' files')
    : 'Showing ' + count + ' of ' + files.length + ' files'

  return (
    <Popover.Root onOpenChange={(open) => {
      if (!open) {
        setQuery('')
      }
    }}
    >
      <Popover.Trigger
        render={<Button
          variant='ghost'
          className='h-8 gap-2 px-2 text-xs'
        />}
      >
        <span
          aria-hidden='true'
          className={count > 0 ? 'status-dot live' : 'status-dot'}
        />
        {label}
        <ChevronDown
          aria-hidden='true'
          className='size-3.5 text-muted-foreground'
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
            className='flex max-h-80 w-72 flex-col rounded-lg border border-border bg-card p-1.5 shadow-lg'
          >
            <Popover.Title className='px-2 py-1 text-xs font-medium text-muted-foreground'>Visible log files</Popover.Title>
            <input
              ref={searchInput}
              type='search'
              aria-label='Search log files'
              placeholder='Search files'
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className='m-1 h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring'
            />
            <div className='flex gap-1 border-b border-border p-1'>
              <Button
                variant='ghost'
                className='h-7 px-2 text-xs'
                disabled={busy || !canSelect}
                onClick={() => onChange(matchingFiles, true)}
              >
                {search ? 'Select matches' : 'Select all'}
              </Button>
              <Button
                variant='ghost'
                className='h-7 px-2 text-xs'
                disabled={busy || !canDeselect}
                onClick={() => onChange(matchingFiles, false)}
              >
                {search ? 'Deselect matches' : 'Deselect all'}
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
                <label
                  key={file}
                  className='flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-accent'
                  title={file}
                >
                  <Checkbox
                    disabled={busy}
                    checked={!disabledFiles.has(file)}
                    onCheckedChange={(checked) => onChange([file], checked)}
                  />
                  <span className='truncate font-mono text-xs'>{file}</span>
                </label>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
