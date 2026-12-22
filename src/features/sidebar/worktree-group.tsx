import type { WorktreeEntry } from '@/features/projects/project-types'
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

interface WorktreeGroupProps {
  label: string
  showLabel: boolean
  listLabel: string
  entries: WorktreeEntry[]
  render: (entry: WorktreeEntry) => ReactNode
  children?: ReactNode
}

export function WorktreeGroup({ label, showLabel, listLabel, entries, render, children }: WorktreeGroupProps) {
  // The same elements render with or without the heading, so rows keep focus when a project gains a group.
  return (
    <section aria-label={showLabel ? label : undefined}>
      {showLabel && (
        <h3 className='px-2 pt-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase'>
          {label}
        </h3>
      )}
      {(entries.length > 0 || !!children) && (
        <ul
          className={cn('sidebar-row-list', !showLabel && 'pt-1')}
          aria-label={showLabel ? undefined : listLabel}
        >
          {entries.map(render)}
          {children}
        </ul>
      )}
    </section>
  )
}
