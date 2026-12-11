import { useEffect, useRef, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'

import type { LogSettings, SettingsChanges } from './use-log-settings'

type Props = {
  settings: LogSettings
  repositoryName: string
  worktreeRoot?: string
  busy: boolean
  error: string
  onClose: () => void
  onSave: (changes: SettingsChanges) => void
}

const inputClass = 'h-9 min-w-0 w-full rounded-md border border-input bg-background px-3 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'

export function LogDirectorySettings({ settings, repositoryName, worktreeRoot, busy, error, onClose, onSave }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [defaultDirectory, setDefaultDirectory] = useState(settings.defaultDirectory)
  const [override, setOverride] = useState(settings.overrideDirectory ?? '')
  const [picking, setPicking] = useState(false)
  const [pickerError, setPickerError] = useState('')
  const defaultChanged = defaultDirectory !== settings.defaultDirectory
  const overrideChanged = !!worktreeRoot && (override || null) !== settings.overrideDirectory

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  async function pickOverride() {
    setPickerError('')
    setPicking(true)
    try {
      const folder = await open({ directory: true, multiple: false, title: 'Choose a worktree log folder' })
      if (folder !== null) setOverride(folder)
    } catch (error) {
      setPickerError(error instanceof Error ? error.message : String(error))
    } finally {
      setPicking(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className='fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-auto rounded-xl border border-border bg-card p-5 text-foreground backdrop:bg-black/70'
      aria-labelledby='log-settings-title'
      onCancel={(event) => {
        event.preventDefault()
        if (!busy && !picking) onClose()
      }}
    >
      <form className='grid gap-5' onSubmit={(event) => {
        event.preventDefault()
        if (busy || picking || (!defaultChanged && !overrideChanged)) return
        onSave({
          defaultDirectory: defaultChanged ? defaultDirectory : undefined,
          worktreeOverride: overrideChanged ? { directory: override || null } : undefined,
        })
      }}>
        <div>
          <h2 className='text-lg font-semibold' id='log-settings-title'>Log directories</h2>
          <p className='truncate text-sm text-muted-foreground' title={repositoryName}>{repositoryName}</p>
        </div>

        <div className='grid gap-1'>
          <label htmlFor='repository-log-directory' className='text-sm font-medium'>Repository default</label>
          <input
            id='repository-log-directory'
            className={inputClass}
            value={defaultDirectory}
            onChange={(event) => setDefaultDirectory(event.target.value)}
            aria-describedby='repository-log-help'
            disabled={busy || picking}
            required
            spellCheck={false}
          />
          <p id='repository-log-help' className='text-xs text-muted-foreground'>
            Enter a path relative to the root of each worktree.
          </p>
        </div>

        {worktreeRoot && (
          <div className='grid gap-1 border-t border-border pt-4'>
            <label htmlFor='worktree-log-directory' className='text-sm font-medium'>Worktree override</label>
            <p className='truncate font-mono text-xs text-muted-foreground' title={worktreeRoot}>{worktreeRoot}</p>
            <div className='mt-1 flex gap-2'>
              <input
                id='worktree-log-directory'
                className={inputClass}
                value={override}
                placeholder='Inherits the repository default'
                onChange={(event) => setOverride(event.target.value)}
                aria-describedby='worktree-log-help'
                disabled={busy || picking}
                spellCheck={false}
              />
              <Button
                variant='ghost'
                type='button'
                disabled={busy || picking}
                onClick={pickOverride}
              >
                <FolderOpen aria-hidden='true' />
                Browse…
              </Button>
            </div>
            <p id='worktree-log-help' className='text-xs text-muted-foreground'>
              Enter a worktree-relative path or choose an absolute folder.
            </p>
            {override && (
              <Button
                className='mt-1 justify-self-start'
                variant='ghost'
                type='button'
                disabled={busy || picking}
                onClick={() => setOverride('')}
              >
                Use repository default
              </Button>
            )}
          </div>
        )}

        {(error || pickerError) && <p className='notice' role='alert'>{error || pickerError}</p>}

        <div className='flex justify-end gap-2 border-t border-border pt-4'>
          <Button type='button' variant='ghost' disabled={busy || picking} onClick={onClose}>Cancel</Button>
          <Button type='submit' disabled={busy || picking || (!defaultChanged && !overrideChanged)}>
            {busy ? 'Saving…' : 'Save settings'}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
