import { useEffect, useRef, useState } from 'react'
import { open } from '@tauri-apps/plugin-dialog'
import { FolderOpen } from 'lucide-react'

import type { LogSettings, SettingsChanges } from './use-log-settings'

import { Button } from '@/components/ui/button'
import { projectLocationLabel, remotePathDetails } from '@/features/projects/remote-path'

interface LogDirectorySettingsProps {
  settings: LogSettings
  repositoryId: string
  repositoryName: string
  sshUser: string | null
  worktreeRoot?: string
  busy: boolean
  error: string
  onClose: () => void
  onSave: (changes: SettingsChanges) => void
}

const inputClass = 'h-9 min-w-0 w-full rounded-md border border-input bg-background px-3 font-mono text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'

export function LogDirectorySettings({ settings, repositoryId, repositoryName, sshUser, worktreeRoot, busy, error, onClose, onSave }: LogDirectorySettingsProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const remote = remotePathDetails(repositoryId, sshUser)
  const projectLabel = projectLocationLabel(repositoryName, remote?.host ?? null)
  const savedDirectory = worktreeRoot ? settings.overrideDirectory ?? '' : settings.defaultDirectory
  const [directory, setDirectory] = useState(savedDirectory)
  const [picking, setPicking] = useState(false)
  const [pickerError, setPickerError] = useState('')
  const changed = directory !== savedDirectory

  let directoryHelp = 'Enter a path relative to the root of each worktree.'
  if (worktreeRoot) {
    directoryHelp = remote
      ? 'Enter a worktree-relative path such as tmp/logs or an absolute path on the remote host such as /var/log/my-app.'
      : 'Enter a worktree-relative path or choose an absolute folder.'
  }

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  async function pickOverride() {
    setPickerError('')
    setPicking(true)
    try {
      const folder = await open({
        directory: true,
        multiple: false,
        title: 'Choose a worktree log folder'
      })

      if (folder !== null) {
        setDirectory(folder)
      }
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
        if (!busy && !picking) {
          onClose()
        }
      }}
    >
      <form
        className='grid grid-cols-1 gap-5'
        onSubmit={(event) => {
          event.preventDefault()
          if (busy || picking || !changed) {
            return
          }

          onSave(worktreeRoot ? { worktreeOverride: { directory: directory || null } } : { defaultDirectory: directory })
        }}
      >
        <div>
          <h2
            className='text-lg font-semibold'
            id='log-settings-title'
          >{worktreeRoot ? 'Worktree log directory' : 'Log directories'}</h2>
          <p
            className='truncate text-sm text-muted-foreground'
            title={projectLabel}
          >{projectLabel}</p>
          {worktreeRoot && <p
            className='truncate font-mono text-xs text-muted-foreground'
            title={worktreeRoot}
          >{worktreeRoot}</p>}
        </div>

        <div className='grid gap-1'>
          <label
            htmlFor='log-directory'
            className='text-sm font-medium'
          >{worktreeRoot ? 'Worktree override' : 'Repository default'}</label>
          <div className='flex items-center gap-2'>
            <input
              id='log-directory'
              className={inputClass}
              value={directory}
              placeholder={worktreeRoot ? 'Inherits the repository default' : undefined}
              onChange={(event) => setDirectory(event.target.value)}
              aria-describedby='log-directory-help'
              disabled={busy || picking}
              required={!worktreeRoot}
              spellCheck={false}
            />
            {worktreeRoot && !remote && (
              <Button
                variant='ghost'
                size='icon'
                type='button'
                aria-label='Browse for a log directory'
                title='Browse for a log directory'
                disabled={busy || picking}
                onClick={pickOverride}
              >
                <FolderOpen aria-hidden='true' />
              </Button>
            )}
          </div>
          <p
            id='log-directory-help'
            className='text-xs text-muted-foreground'
          >
            {directoryHelp}
          </p>
          {worktreeRoot && directory && (
            <Button
              className='mt-1 justify-self-start'
              variant='ghost'
              type='button'
              disabled={busy || picking}
              onClick={() => setDirectory('')}
            >
              Use repository default
            </Button>
          )}
        </div>

        {(error || pickerError) && <p
          className='notice'
          role='alert'
        >{error || pickerError}</p>}

        <div className='flex flex-wrap justify-end gap-2 border-t border-border pt-4'>
          <Button
            type='button'
            variant='ghost'
            disabled={busy || picking}
            onClick={onClose}
          >Cancel</Button>
          <Button
            type='submit'
            variant='gold'
            disabled={busy || picking || !changed}
          >
            {busy ? 'Saving…' : 'Save settings'}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
