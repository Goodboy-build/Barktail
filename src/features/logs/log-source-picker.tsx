import { Popover } from '@base-ui/react/popover'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

export function LogSourcePicker({ files, disabledFiles, busy, onChange }: {
  files: string[]
  disabledFiles: ReadonlySet<string>
  busy: boolean
  onChange: (file: string, enabled: boolean) => void
}) {
  const count = files.filter((file) => !disabledFiles.has(file)).length
  const label = count === files.length
    ? 'Watching ' + count + (count === 1 ? ' file' : ' files')
    : 'Showing ' + count + ' of ' + files.length + ' files'

  return (
    <Popover.Root>
      <Popover.Trigger
        render={<Button variant='ghost' className='h-8 gap-2 px-2 text-xs' />}
      >
        <span aria-hidden='true' className={count > 0 ? 'status-dot live' : 'status-dot'} />
        {label}
        <ChevronDown aria-hidden='true' className='size-3.5 text-muted-foreground' />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align='start' sideOffset={6} className='z-20'>
          <Popover.Popup className='max-h-64 w-60 overflow-y-auto rounded-lg border border-border bg-card p-1.5 shadow-lg'>
            <Popover.Title className='px-2 py-1 text-xs font-medium text-muted-foreground'>Visible log files</Popover.Title>
            {files.map((file) => (
              <label
                key={file}
                className='flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-accent'
                title={file}
              >
                <Checkbox disabled={busy} checked={!disabledFiles.has(file)} onCheckedChange={(checked) => onChange(file, checked)} />
                <span className='truncate font-mono text-xs'>{file}</span>
              </label>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
