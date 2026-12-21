import { useEffect, useRef, useState } from 'react'

import type { CloudLogView, CloudLogViewOptions, TerminalDefaults } from '@/lib/bindings'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { CloudLogRangeField } from '@/features/logs/cloud-log-range-field'

export type CloudProjectDialogTarget =
  | { kind: 'connect' }
  | { kind: 'view', projectId: string, view: CloudLogView | null }

interface CloudProjectDialogProps {
  target: CloudProjectDialogTarget
  busy: boolean
  error: string
  defaults: TerminalDefaults
  onClose: () => void
  onSave: (name: string, filter: string, options: CloudLogViewOptions) => void
}

export function CloudProjectDialog({ target, busy, error, defaults, onClose, onSave }: CloudProjectDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const connecting = target.kind === 'connect'
  const [name, setName] = useState(connecting ? '' : target.view?.name ?? '')
  const [filter, setFilter] = useState(connecting ? '' : target.view?.filter ?? '')
  const [options, setOptions] = useState<CloudLogViewOptions>({})
  const viewTitle = !connecting && target.view ? 'Edit log view' : 'Add log view'
  const title = connecting ? 'Add Google Cloud project' : viewTitle
  const saveLabel = connecting ? 'Connect' : 'Save view'
  const progressLabel = connecting ? 'Checking access…' : 'Saving…'
  const complete = name.trim() && (connecting || filter.trim())

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    element?.querySelector('input')?.focus()
    return () => element?.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      className='fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-2xl backdrop:bg-black/70'
      aria-labelledby='cloud-project-dialog-title'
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
          if (!busy && complete) {
            onSave(name.trim(), filter, options)
          }
        }}
      >
        <div>
          <h2
            className='text-lg font-semibold'
            id='cloud-project-dialog-title'
          >{title}</h2>
          <p
            className='mt-1 text-sm text-muted-foreground wrap-anywhere'
            id='cloud-project-dialog-description'
          >
            {connecting
              ? <>Barktail uses the active Google Cloud CLI account. Sign in from Terminal with <code>gcloud auth login</code>.</>
              : target.projectId}
          </p>
        </div>
        <div className='grid gap-1'>
          <label
            className='text-sm font-medium'
            htmlFor='cloud-project-dialog-name'
          >{connecting ? 'Project ID' : 'View name'}</label>
          <Input
            id='cloud-project-dialog-name'
            className='h-9'
            value={name}
            maxLength={connecting ? undefined : 80}
            placeholder={connecting ? 'my-cloud-project' : undefined}
            autoCapitalize={connecting ? 'none' : undefined}
            spellCheck={!connecting}
            readOnly={busy}
            aria-describedby={connecting ? 'cloud-project-dialog-description' : undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {!connecting && (
          <div className='grid gap-1'>
            <label
              className='text-sm font-medium'
              htmlFor='cloud-project-filter'
            >Cloud Logging filter</label>
            <textarea
              id='cloud-project-filter'
              className='min-h-24 resize-y rounded-md border border-input bg-background px-2.5 py-2 font-mono text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30'
              placeholder='severity >= WARNING'
              value={filter}
              maxLength={20_000}
              readOnly={busy}
              spellCheck={false}
              autoCapitalize='none'
              onChange={(event) => setFilter(event.target.value)}
            />
          </div>
        )}
        {!connecting && (
          <fieldset>
            <legend className='mb-2 text-sm font-medium'>Options</legend>
            <div className='divide-y divide-border rounded-lg border border-border bg-background px-3 text-sm'>
              <CloudLogRangeField
                value={options.range ?? target.view?.range ?? defaults.cloudRange}
                disabled={busy}
                onChange={(range) => setOptions((current) => ({
                  ...current,
                  range
                }))}
              />
              <label className='flex cursor-pointer items-center justify-between gap-3 py-3'>
                Show timeline
                <Checkbox
                  checked={options.showTimeline ?? target.view?.showTimeline ?? target.view?.viewer?.showTimeline ?? defaults.showTimeline}
                  disabled={busy}
                  onCheckedChange={(showTimeline) => setOptions((current) => ({
                    ...current,
                    showTimeline
                  }))}
                />
              </label>
              <label className='flex cursor-pointer items-center justify-between gap-3 py-3'>
                Group by trace
                <Checkbox
                  checked={options.groupByTrace ?? target.view?.groupByTrace ?? false}
                  disabled={busy}
                  onCheckedChange={(groupByTrace) => setOptions((current) => ({
                    ...current,
                    groupByTrace
                  }))}
                />
              </label>
            </div>
          </fieldset>
        )}
        {error && (
          <p
            className='notice'
            role='alert'
          >{error}</p>
        )}
        <div className='flex justify-end gap-2'>
          <Button
            type='button'
            variant='ghost'
            disabled={busy}
            onClick={onClose}
          >Cancel</Button>
          <Button
            type='submit'
            disabled={busy || !complete}
          >
            {busy ? progressLabel : saveLabel}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
