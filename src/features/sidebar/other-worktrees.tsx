import { type ReactNode, useState } from 'react'
import { ChevronDown } from 'lucide-react'

import type { WorktreeEntry } from '@/features/projects/project-types'

import { cn } from '@/lib/utils'

import { SidebarRow } from './sidebar-row'
import { WorktreeGroup } from './worktree-group'

const STORAGE_PREFIX = 'barktail.showCleanWorktrees:'

interface OtherWorktreesProps {
  repositoryId: string
  entries: WorktreeEntry[]
  foldable: boolean
  listLabel: string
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

export function OtherWorktrees({ repositoryId, entries, foldable, listLabel, selectedRoot, isClean, render }: OtherWorktreesProps) {
  const [open, setOpen] = useState(() => readOpen(repositoryId))
  const clean = foldable ? entries.filter((entry) => entry.root !== selectedRoot && isClean(entry)) : []
  const visible = open ? entries : entries.filter((entry) => !clean.includes(entry))
  const cleanLabel = clean.length === 1 ? '1 clean worktree' : `${clean.length} clean worktrees`

  function toggle() {
    const next = !open
    setOpen(next)
    try {
      localStorage.setItem(STORAGE_PREFIX + repositoryId, String(next))
    } catch {
      // Folding still works without storage, it just isn't remembered.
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
        <SidebarRow
          label={open ? 'Hide clean worktrees' : cleanLabel}
          icon={(
            <ChevronDown
              className={cn(open && 'rotate-180')}
              aria-hidden='true'
            />
          )}
          buttonProps={{
            'aria-expanded': open,
            className: 'text-muted-foreground',
            onClick: toggle
          }}
        />
      )}
    </WorktreeGroup>
  )
}
