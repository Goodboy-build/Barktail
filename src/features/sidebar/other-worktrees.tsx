import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { WorktreeEntry } from '@/features/projects/project-types'
import { WorktreeGroup } from './worktree-group'

const STORAGE_PREFIX = 'barktail.showCleanWorktrees:'

interface OtherWorktreesProps {
  repositoryId: string
  entries: WorktreeEntry[]
  /** False when Other worktrees is the project's only group: then nothing is folded and no heading shows. */
  foldable: boolean
  /** The list's accessible name while the heading is hidden. */
  listLabel: string
  /** The worktree open in the active pane, which stays listed even when it's clean. */
  selectedRoot?: string
  isClean: (entry: WorktreeEntry) => boolean
  render: (entry: WorktreeEntry) => ReactNode
}

function readOpen(repositoryId: string) {
  try {
    return localStorage.getItem(STORAGE_PREFIX + repositoryId) === 'true'
  } catch {
    return false
  }
}

/** Other worktrees, with the clean ones folded away so unfinished work stays in view. */
export function OtherWorktrees({ repositoryId, entries, foldable, listLabel, selectedRoot, isClean, render }: OtherWorktreesProps) {
  const [open, setOpen] = useState(() => readOpen(repositoryId))
  const clean = foldable ? entries.filter((entry) => entry.root !== selectedRoot && isClean(entry)) : []
  const visible = open ? entries : entries.filter((entry) => !clean.includes(entry))

  function toggle() {
    const next = !open
    setOpen(next)
    try {
      localStorage.setItem(STORAGE_PREFIX + repositoryId, String(next))
    } catch {
      // The section still toggles when storage is unavailable.
    }
  }

  return (
    <WorktreeGroup
      label='Other worktrees'
      showLabel={foldable}
      listLabel={listLabel}
      entries={visible}
      render={render}
    >
      {clean.length > 0 && (
        <button
          type='button'
          aria-expanded={open}
          onClick={toggle}
          className='flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'
        >
          <ChevronDown
            className={cn('size-3.5 shrink-0', open && 'rotate-180')}
            aria-hidden='true'
          />
          {open ? 'Hide clean worktrees' : clean.length === 1 ? '1 clean worktree' : `${clean.length} clean worktrees`}
        </button>
      )}
    </WorktreeGroup>
  )
}
