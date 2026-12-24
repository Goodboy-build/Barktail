import { useEffect, useRef, useState } from 'react'

import type { CloudLogView } from '@/lib/bindings'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export type CloudProjectDialogTarget =
  | { kind: 'connect' }
  | { kind: 'account', projectId: string, account?: string }
  | { kind: 'view', projectId: string, view: CloudLogView | null }

export type CloudProjectDialogChange =
  | { kind: 'connect' | 'account', projectId: string, account?: string }
  | { kind: 'view', projectId: string, oldName: string | null, name: string, filter: string }

interface CloudProjectDialogProps {
  target: CloudProjectDialogTarget
  busy: boolean
  error: string
  onClose: () => void
  onSave: (change: CloudProjectDialogChange) => void
}

export function CloudProjectDialog({ target, busy, error, onClose, onSave }: CloudProjectDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const connecting = target.kind === 'connect'
  const editingAccount = target.kind === 'account'
  const view = target.kind === 'view' ? target.view : null
  const [name, setName] = useState(view?.name ?? '')
  const [filter, setFilter] = useState(view?.filter ?? '')
  const [account, setAccount] = useState(editingAccount ? target.account ?? '' : '')
  const [title, saveLabel] = {
    connect: ['Add Google Cloud project', 'Connect'],
    account: ['Edit Google Cloud account', 'Save account'],
    view: [view ? 'Edit log view' : 'Add log view', 'Save view']
  }[target.kind]

  const progressLabel = target.kind === 'view' ? 'Saving…' : 'Checking access…'
  const complete = editingAccount || Boolean(name.trim() && (connecting || filter.trim()))

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    element?.querySelector('input')?.focus()
    return () => element?.close()
  }, [])

  function save() {
    if (target.kind === 'view') {
      onSave({
        kind: 'view',
        projectId: target.projectId,
        oldName: target.view?.name ?? null,
        name: name.trim(),
        filter
      })
    } else {
      onSave({
        kind: target.kind,
        projectId: editingAccount ? target.projectId : name.trim(),
        account: account.trim() || undefined
      })
    }
  }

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
            save()
          }
        }}
      >
        <div>
          <h2
            className='text-lg font-semibold'
            id='cloud-project-dialog-title'
          >{title}</h2>
          {!connecting && (
            <p className='mt-1 text-sm text-muted-foreground wrap-anywhere'>{target.projectId}</p>
          )}
        </div>
        {!editingAccount && (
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
              onChange={(event) => setName(event.target.value)}
            />
          </div>
        )}
        {target.kind === 'view'
          ? (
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
          )
          : (
            <div className='grid gap-1'>
              <label
                className='text-sm font-medium'
                htmlFor='cloud-project-account'
              >Google Cloud CLI account</label>
              <Input
                id='cloud-project-account'
                className='h-9'
                placeholder='Use active account'
                value={account}
                autoCapitalize='none'
                autoComplete='off'
                spellCheck={false}
                readOnly={busy}
                aria-describedby='cloud-project-account-hint'
                onChange={(event) => setAccount(event.target.value)}
              />
              <p
                className='text-sm text-muted-foreground'
                id='cloud-project-account-hint'
              >
                Enter an account from <code>gcloud auth list</code> or leave blank to use the active account.
                {' '}To add another without changing the default, run <code>gcloud auth login EMAIL --no-activate</code>.
              </p>
            </div>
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
