import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { WorktreeEntry } from './project-types'
import type { ActivityByRoot } from './use-worktree-activity'

const STORAGE_PREFIX = 'barktail.showCleanWorktrees:'

interface OtherWorktreesProps {
  repositoryId: string
  entries: WorktreeEntry[]
  activity: ActivityByRoot
  render: (entry: WorktreeEntry) => ReactNode
}

function hasWork(activity: ActivityByRoot, entry: WorktreeEntry) {
  const git = activity[entry.root]?.git
  return !git || git.staged + git.unstaged + git.untracked + git.conflicted + git.unpushed > 0
}

function readOpen(repositoryId: string) {
  try {
    return localStorage.getItem(STORAGE_PREFIX + repositoryId) === 'true'
  } catch {
    return false
  }
}

/** Other worktrees, with the clean ones folded away so unfinished work stays in view. */
export function OtherWorktrees({ repositoryId, entries, activity, render }: OtherWorktreesProps) {
  const [open, setOpen] = useState(() => readOpen(repositoryId))
  const clean = entries.filter((entry) => !hasWork(activity, entry))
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
    <section aria-label='Other worktrees'>
      <h3 className='px-2 pt-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase'>
        Other worktrees
      </h3>
      {visible.length > 0 && <ul className='space-y-px'>{visible.map(render)}</ul>}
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
    </section>
  )
}
