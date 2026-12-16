import { useLayoutEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ArrowUp, ChevronRight, Folder, House, LoaderCircle, Server } from 'lucide-react'

import type { Repository } from './project-types'
import type { RemoteDirectory } from '@/lib/bindings'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'

import { childFolderPath, createRemoteDirectoryLookup } from './remote-directory-browser'
import { remoteHost } from './remote-path'

interface RemoteRepositoryDialogProps {
  repositories: Repository[]
  onClose: () => void
  onAdd: (repository: Repository) => void
}

export function RemoteRepositoryDialog({ repositories, onClose, onAdd }: RemoteRepositoryDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const hostInput = useRef<HTMLInputElement>(null)
  const pathInput = useRef<HTMLInputElement>(null)
  const [lookup] = useState(createRemoteDirectoryLookup)
  const [host, setHost] = useState('')
  const [path, setPath] = useState('')
  const [directory, setDirectory] = useState<RemoteDirectory | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [showHidden, setShowHidden] = useState(false)
  const [error, setError] = useState('')
  const destination = host.trim()
  const savedHosts = [...new Set(repositories.map((repository) => remoteHost(repository.commonDir)).filter((host) => host !== null))]
  const visibleDirectory = directory?.path === path ? directory : null
  const folders = visibleDirectory?.directories.filter((name) => showHidden || !name.startsWith('.')) ?? []
  const busy = browsing || adding

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    hostInput.current?.focus()
    return () => {
      lookup.invalidate()
      element?.close()
    }
  }, [lookup])

  async function browse(folder: string) {
    setBrowsing(true)
    setError('')
    setPath(folder)
    const result = await lookup.list(destination, folder)
    if (!result) {
      return
    }

    if (result.directory) {
      setDirectory(result.directory)
      setPath(result.directory.path)
    }

    setError(result.error)
    setBrowsing(false)
  }

  function navigate(folder: string) {
    pathInput.current?.focus({ preventScroll: true })
    void browse(folder)
  }

  function clearLookup() {
    lookup.invalidate()
    setBrowsing(false)
    setError('')
  }

  async function addRepository() {
    setAdding(true)
    setError('')
    try {
      onAdd(await invoke<Repository>('open_remote_repository', {
        host: destination,
        folder: path
      }))
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
      setAdding(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className='fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-2xl backdrop:bg-black/70'
      aria-labelledby='remote-repository-title'
      onCancel={(event) => {
        event.preventDefault()
        if (!adding) {
          onClose()
        }
      }}
    >
      <form
        className='flex max-h-[calc(100dvh-2rem-2px)] flex-col'
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy && destination) {
            void browse(path)
          }
        }}
      >
        <div className='flex min-h-0 flex-col gap-3 overflow-auto px-5 pt-4 pb-3 [@media(max-height:460px)]:gap-2'>
          <header className='flex shrink-0 items-center gap-3'>
            <div className='grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-accent text-gold'>
              <Server
                className='size-5'
                aria-hidden='true'
              />
            </div>
            <div>
              <h2
                id='remote-repository-title'
                className='text-lg font-semibold'
              >Add repository via SSH</h2>
              <p className='mt-0.5 text-sm text-muted-foreground [@media(max-height:460px)]:sr-only'>Choose a Git checkout or a folder inside it.</p>
            </div>
          </header>

          <div className='grid min-w-0 shrink-0 gap-1'>
            <label
              className='text-sm font-medium'
              htmlFor='remote-ssh-host'
            >SSH host</label>
            <Input
              id='remote-ssh-host'
              ref={hostInput}
              className='h-9 font-mono'
              list={savedHosts.length ? 'remote-saved-hosts' : undefined}
              placeholder='user@hostname'
              aria-describedby='remote-ssh-host-help'
              value={host}
              readOnly={adding}
              spellCheck={false}
              autoCapitalize='none'
              onChange={(event) => {
                clearLookup()
                setHost(event.target.value)
                setDirectory(null)
                if (visibleDirectory) {
                  setPath('')
                }
              }}
              required
            />
            {savedHosts.length > 0 && (
              <datalist id='remote-saved-hosts'>
                {savedHosts.map((savedHost) => (
                  <option
                    key={savedHost}
                    value={savedHost}
                  />
                ))}
              </datalist>
            )}
            <p
              id='remote-ssh-host-help'
              className='text-xs leading-relaxed text-muted-foreground'
            >
              Use a hostname, <code>user@hostname</code>, or an alias in <code>~/.ssh/config</code>.
              <span className='block'>Requires Git and SSH key access. Barktail copies its agent to <code>~/.cache/barktail</code> on the remote device.</span>
            </p>
          </div>

          <div className='grid min-w-0 shrink-0 gap-1'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <label
                className='text-sm font-medium'
                htmlFor='remote-folder-path'
              >Remote folder</label>
              {visibleDirectory && !browsing && (
                <label className='flex items-center gap-2 text-xs text-muted-foreground'>
                  <Checkbox
                    aria-label='Show hidden folders'
                    checked={showHidden}
                    disabled={adding}
                    onCheckedChange={setShowHidden}
                  />
                  Show hidden folders
                </label>
              )}
            </div>
            <div className='flex items-center gap-1.5'>
              <Button
                size='icon'
                variant='ghost'
                aria-label='Go to home folder'
                title='Go to home folder'
                disabled={busy || !destination}
                onClick={() => navigate('')}
              >
                <House aria-hidden='true' />
              </Button>
              <Button
                size='icon'
                variant='ghost'
                aria-label='Go to parent folder'
                title='Go to parent folder'
                disabled={busy || !visibleDirectory?.parent}
                onClick={() => {
                  if (visibleDirectory?.parent) {
                    navigate(visibleDirectory.parent)
                  }
                }}
              >
                <ArrowUp aria-hidden='true' />
              </Button>
              <Input
                id='remote-folder-path'
                ref={pathInput}
                className='h-9 font-mono'
                aria-describedby='remote-folder-help'
                placeholder='Remote home folder'
                value={path}
                readOnly={adding}
                spellCheck={false}
                autoCapitalize='none'
                onChange={(event) => {
                  clearLookup()
                  setPath(event.target.value)
                }}
              />
              <Button
                type='submit'
                variant='ghost'
                className='border border-border'
                disabled={busy || !destination}
              >Browse</Button>
            </div>
            <p
              id='remote-folder-help'
              className='text-xs text-muted-foreground'
            >Enter an absolute path or a path starting with <code>~/</code>.</p>
          </div>

          {error && (
            <p
              className='notice max-h-24 overflow-auto whitespace-pre-wrap'
              role='alert'
            >{error}</p>
          )}

          {(browsing || visibleDirectory) && (
            <div className='max-h-[clamp(7rem,30dvh,13rem)] min-h-16 overflow-auto rounded-lg border border-border bg-background p-1'>
              {browsing && (
                <p
                  role='status'
                  className='flex min-h-14 items-center justify-center gap-2 px-3 text-center text-sm text-muted-foreground'
                >
                  <LoaderCircle
                    className='size-4 motion-safe:animate-spin'
                    aria-hidden='true'
                  />
                  Loading folders…
                </p>
              )}
              {!browsing && folders.length > 0 && (
                <ul aria-label={'Folders in ' + path}>
                  {folders.map((name) => (
                    <li key={name}>
                      <Button
                        variant='ghost'
                        className='h-8 w-full justify-start gap-2 px-2 text-left font-normal'
                        disabled={adding}
                        onClick={() => navigate(childFolderPath(path, name))}
                        title={name}
                      >
                        <Folder
                          className='text-gold'
                          aria-hidden='true'
                        />
                        <span
                          className='min-w-0 flex-1 truncate'
                          dir='auto'
                        >{name}</span>
                        <ChevronRight
                          className='text-muted-foreground'
                          aria-hidden='true'
                        />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {!browsing && folders.length === 0 && (
                <p className='grid min-h-14 place-items-center px-3 text-center text-sm text-muted-foreground'>No folders to show.</p>
              )}
            </div>
          )}
        </div>

        <footer className='flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-5 py-3'>
          <Button
            variant='ghost'
            disabled={adding}
            onClick={onClose}
          >Cancel</Button>
          <Button
            variant='gold'
            disabled={busy || !destination || !path}
            onClick={() => void addRepository()}
          >{adding ? 'Adding repository…' : 'Add repository'}</Button>
        </footer>
      </form>
    </dialog>
  )
}
