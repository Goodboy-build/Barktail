import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'

import { gitWorktreeLabel, type WorktreeEntry } from './project-types'

interface RenameWorktreeDialogProps {
  entry: WorktreeEntry
  name: string | null
  busy: boolean
  error: string
  onClose: () => void
  onSave: (name: string | null) => void
}

export function RenameWorktreeDialog({ entry, name, busy, error, onClose, onSave }: RenameWorktreeDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [draft, setDraft] = useState(name ?? '')
  const nextName = draft.trim() || null
  const changed = nextName !== name

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      className='fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm overflow-auto rounded-xl border border-border bg-card p-5 text-foreground backdrop:bg-black/70'
      aria-labelledby='rename-worktree-title'
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) {
          onClose()
        }
      }}
    >
      <form
        className='grid grid-cols-1 gap-4'
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && changed) {
            onSave(nextName)
          }
        }}
      >
        <div>
          <h2
            className='text-lg font-semibold'
            id='rename-worktree-title'
          >Rename worktree</h2>
          <p
            className='truncate font-mono text-xs text-muted-foreground'
            title={entry.root}
          >{entry.root}</p>
        </div>
        <div className='grid gap-1'>
          <label
            className='text-sm font-medium'
            htmlFor='worktree-name'
          >Display name</label>
          <input
            id='worktree-name'
            className='h-9 min-w-0 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={gitWorktreeLabel(entry)}
            aria-describedby='worktree-name-help'
            dir='auto'
            disabled={busy}
          />
          <p
            id='worktree-name-help'
            className='text-xs text-muted-foreground'
          >Leave blank to use the Git name.</p>
        </div>
        {error && <p
          className='notice'
          role='alert'
        >{error}</p>}
        <div className='flex flex-wrap justify-end gap-2'>
          <Button
            type='button'
            variant='ghost'
            disabled={busy}
            onClick={onClose}
          >Cancel</Button>
          <Button
            type='submit'
            disabled={busy || !changed}
          >{busy ? 'Saving…' : 'Save name'}</Button>
        </div>
      </form>
    </dialog>
  )
}
