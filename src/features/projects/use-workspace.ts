import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { canOpen, type Repository, type WorktreeEntry } from './project-types'

type Selection = { commonDir: string, root: string }

type SavedWorkspace = {
  repositories: Repository[]
  selection: Selection | null
}

type Stream = {
  start: (root: string) => Promise<void>
  stop: () => Promise<void>
  selectedRoot?: string
}

function initialSelection({ repositories, selection }: SavedWorkspace) {
  const savedRepository = repositories.find((entry) => entry.commonDir === selection?.commonDir)
  if (selection && savedRepository?.worktrees.some((entry) => entry.root === selection.root && canOpen(entry))) {
    return selection
  }
  const available = repositories.find((entry) => entry.initialRoot)
  return available?.initialRoot ? { commonDir: available.commonDir, root: available.initialRoot } : null
}

async function refreshRepository(repository: Repository): Promise<Repository> {
  try {
    const worktrees = await invoke<WorktreeEntry[]>('list_worktrees', { commonDir: repository.commonDir })
    return { ...repository, worktrees, unavailable: null }
  } catch (error) {
    return { ...repository, unavailable: String(error) }
  }
}

export function useWorkspace({ start, stop, selectedRoot }: Stream, suspendRefresh: boolean) {
  const [repositories, setRepositories] = useState<Repository[]>([])
  const [activeRepositoryId, setActiveRepositoryId] = useState<string | null>(null)
  const [starting, setStarting] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)
  const repository = repositories.find((entry) => entry.commonDir === activeRepositoryId)

  const startWorktree = useCallback(async (repositoryId: string, root: string) => {
    await start(root)
    setActiveRepositoryId(repositoryId)
  }, [start])

  useEffect(() => {
    let cancelled = false
    async function restore() {
      try {
        const saved = await invoke<SavedWorkspace>('load_workspace')
        if (cancelled) return
        setRepositories(saved.repositories)

        const selection = initialSelection(saved)
        if (selection) await startWorktree(selection.commonDir, selection.root)
        else setActiveRepositoryId(saved.repositories[0]?.commonDir ?? null)
      } catch (error) {
        if (!cancelled) setError(error instanceof Error ? error.message : String(error))
      } finally {
        if (!cancelled) setStarting(false)
      }
    }

    void restore()
    return () => { cancelled = true }
  }, [startWorktree])

  const runAction = useCallback(async (action: () => Promise<void>) => {
    if (starting || busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [starting])

  function addRepository() {
    void runAction(async () => {
      const folder = await open({ directory: true, multiple: false, title: 'Add a Git repository' })
      if (folder === null) return

      const next = await invoke<Repository>('open_repository', { folder })
      setRepositories((current) =>
        current.some((entry) => entry.commonDir === next.commonDir)
          ? current.map((entry) => entry.commonDir === next.commonDir ? next : entry)
          : [...current, next],
      )

      if (next.initialRoot) {
        if (next.commonDir !== activeRepositoryId || next.initialRoot !== selectedRoot) {
          await startWorktree(next.commonDir, next.initialRoot)
        }
      } else {
        await stop()
        setActiveRepositoryId(next.commonDir)
      }
    })
  }

  function removeRepository(repositoryId: string) {
    void runAction(async () => {
      await invoke('remove_repository', { commonDir: repositoryId })
      setRepositories((current) => current.filter((entry) => entry.commonDir !== repositoryId))

      if (repositoryId === activeRepositoryId) {
        setActiveRepositoryId(null)
        await stop()
      }
    })
  }

  function selectWorktree(repositoryId: string, root: string) {
    if (repositoryId !== activeRepositoryId || root !== selectedRoot) {
      void runAction(() => startWorktree(repositoryId, root))
    }
  }

  const refreshWorktrees = useCallback((repositoryId?: string) => {
    const targets = repositoryId ? repositories.filter((entry) => entry.commonDir === repositoryId) : repositories
    if (targets.length === 0) return

    void runAction(async () => {
      const results = await Promise.all(targets.map(refreshRepository))
      const refreshed = new Map(results.map((entry) => [entry.commonDir, entry]))
      const active = activeRepositoryId ? refreshed.get(activeRepositoryId) : undefined

      if (selectedRoot && active && !active.unavailable) {
        const stillAvailable = active.worktrees.some((entry) => entry.root === selectedRoot && canOpen(entry))
        if (!stillAvailable) await stop()
      }

      setRepositories((current) => current.map((entry) => refreshed.get(entry.commonDir) ?? entry))
    })
  }, [activeRepositoryId, repositories, runAction, selectedRoot, stop])

  useEffect(() => {
    if (suspendRefresh) return
    const refresh = () => refreshWorktrees()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [refreshWorktrees, suspendRefresh])

  return {
    activeRepositoryId,
    addRepository,
    busy: starting || busy,
    clearError: () => setError(''),
    error,
    refreshWorktrees,
    removeRepository,
    repositories,
    repository,
    runAction,
    selectWorktree,
    starting,
  }
}
