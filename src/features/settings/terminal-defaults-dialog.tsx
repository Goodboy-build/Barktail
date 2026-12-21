import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ChartNoAxesColumnIncreasing, FileText, TextWrap } from 'lucide-react'

import type { TerminalDefaults } from '@/lib/bindings'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { CloudLogRangeField } from '@/features/logs/cloud-log-range-field'
import { logSourceDisplays } from '@/features/logs/log-types'

interface TerminalDefaultsDialogProps {
  defaults: TerminalDefaults
  busy: boolean
  error: string
  onClose: () => void
  onSave: (defaults: TerminalDefaults) => void
}

const toggles = [
  {
    key: 'follow',
    Icon: ArrowDownToLine,
    label: 'Follow latest',
    description: 'Scroll to new lines as they arrive.'
  },
  {
    key: 'wrapLines',
    Icon: TextWrap,
    label: 'Wrap lines',
    description: 'Fit long lines to the width of the pane.'
  },
  {
    key: 'showTimeline',
    Icon: ChartNoAxesColumnIncreasing,
    label: 'Show timeline',
    description: 'Show log activity over time above the output.'
  },
] as const

export function TerminalDefaultsDialog({ defaults, busy, error, onClose, onSave }: TerminalDefaultsDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState(defaults)
  const changed = draft.sourceDisplay !== defaults.sourceDisplay
    || draft.cloudRange !== defaults.cloudRange
    || toggles.some(({ key }) => draft[key] !== defaults[key])

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    element?.querySelector<HTMLInputElement>('input[type=radio]:checked')?.focus()
    return () => element?.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      className='fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-auto rounded-xl border border-border bg-card p-5 text-foreground backdrop:bg-black/70'
      aria-labelledby='terminal-defaults-title'
      aria-describedby='terminal-defaults-description'
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) {
          onClose()
        }
      }}
    >
      <form
        className='grid gap-4'
        onSubmit={(event) => {
          event.preventDefault()
          if (changed && !busy) {
            onSave(draft)
          }
        }}
      >
        <div>
          <h2
            className='text-lg font-semibold'
            id='terminal-defaults-title'
          >Terminal defaults</h2>
          <p
            className='mt-1 text-sm text-muted-foreground'
            id='terminal-defaults-description'
          >New panes use these defaults unless the log source has saved settings. Open panes keep their current settings.</p>
        </div>
        <div className='divide-y divide-border rounded-lg border border-border bg-background px-3 text-sm'>
          <div className='flex items-center justify-between gap-3 py-3'>
            <span
              id='filename-display-label'
              className='flex items-center gap-2 font-medium'
            >
              <FileText
                aria-hidden='true'
                className='size-4 text-muted-foreground'
              />
              Log filenames
            </span>
            <div
              role='radiogroup'
              aria-labelledby='filename-display-label'
              className='flex rounded-md bg-accent p-0.5'
            >
              {logSourceDisplays.map(({ value, label }) => (
                <label
                  key={value}
                  className='cursor-pointer rounded-sm px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground has-checked:bg-primary has-checked:text-primary-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background'
                >
                  <input
                    className='sr-only'
                    type='radio'
                    name='sourceDisplay'
                    value={value}
                    checked={draft.sourceDisplay === value}
                    disabled={busy}
                    onChange={() => setDraft({
                      ...draft,
                      sourceDisplay: value
                    })}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
          {toggles.map(({ key, Icon, label, description }) => (
            <label
              key={key}
              className='flex cursor-pointer items-center gap-2 py-3'
            >
              <Icon
                aria-hidden='true'
                className='size-4 text-muted-foreground'
              />
              <span className='grid flex-1 gap-0.5 font-medium'>
                {label}
                <span
                  id={'default-' + key + '-description'}
                  className='text-xs font-normal text-muted-foreground'
                >{description}</span>
              </span>
              <Checkbox
                aria-label={label}
                aria-describedby={'default-' + key + '-description'}
                checked={draft[key]}
                disabled={busy}
                onCheckedChange={(checked) => setDraft({
                  ...draft,
                  [key]: checked
                })}
              />
            </label>
          ))}
          <CloudLogRangeField
            value={draft.cloudRange}
            disabled={busy}
            onChange={(cloudRange) => setDraft({
              ...draft,
              cloudRange
            })}
          />
        </div>
        {error && <p
          className='notice'
          role='alert'
        >{error}</p>}
        <div className='flex justify-end gap-2'>
          <Button
            type='button'
            variant='ghost'
            onClick={onClose}
            disabled={busy}
          >Cancel</Button>
          <Button
            type='submit'
            variant='gold'
            disabled={busy || !changed}
          >{busy ? 'Saving…' : 'Save settings'}</Button>
        </div>
      </form>
    </dialog>
  )
}
