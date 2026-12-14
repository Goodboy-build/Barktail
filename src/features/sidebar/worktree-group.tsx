import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import type { WorktreeEntry } from '@/features/projects/project-types'

interface WorktreeGroupProps {
  label: string
  /** False when the project has only one group, which then needs no heading. */
  showLabel: boolean
  /** The list's accessible name while the heading is hidden. */
  listLabel: string
  entries: WorktreeEntry[]
  render: (entry: WorktreeEntry) => ReactNode
  children?: ReactNode
}

/**
 * One group of worktree rows. It renders the same elements whether or not the heading shows, so a
 * project gaining or losing a group doesn't remount the rows and drop keyboard focus.
 */
export function WorktreeGroup({ label, showLabel, listLabel, entries, render, children }: WorktreeGroupProps) {
  return (
    <section aria-label={showLabel ? label : undefined}>
      {showLabel && (
        <h3 className='px-2 pt-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase'>
          {label}
        </h3>
      )}
      {entries.length > 0 && (
        <ul
          className={cn('space-y-px', !showLabel && 'pt-1')}
          aria-label={showLabel ? undefined : listLabel}
        >{entries.map(render)}</ul>
      )}
      {children}
    </section>
  )
}
