import { CircleDot, GitBranch, Pin } from 'lucide-react'

import type { WorktreeActivity } from './sidebar-types'
import type { SplitLayout } from '@/features/logs/log-types'

import { Button } from '@/components/ui/button'
import { type TooltipHandle, TooltipTrigger } from '@/components/ui/tooltip'
import { canOpen, type WorktreeEntry, type WorktreePreferences } from '@/features/projects/project-types'
import { cn } from '@/lib/utils'

import { WorktreeActions } from './worktree-actions'
import {
  ageTone,
  ageToneClasses,
  gitToneClasses,
  shortAge,
  type WorktreeDetails,
  worktreeDetails,
  worktreeTitle
} from './worktree-status'

interface WorktreeRowProps {
  entry: WorktreeEntry
  preferences?: WorktreePreferences
  activity?: WorktreeActivity
  unreadable: boolean
  now: number
  tooltip: TooltipHandle<WorktreeDetails>
  selected: boolean
  disabled: boolean
  onSelect: () => void
  onRename: () => void
  onPin: (pinned: boolean) => void
  onSplit: (layout: SplitLayout) => void
  onSettings: () => void
}

export function WorktreeRow({
  entry,
  preferences,
  activity,
  unreadable,
  now,
  tooltip,
  selected,
  disabled,
  onSelect,
  onRename,
  onPin,
  onSplit,
  onSettings
}: WorktreeRowProps) {
  const pinned = preferences?.pinned ?? false
  const WorktreeIcon = entry.detached ? CircleDot : GitBranch
  const Icon = pinned ? Pin : WorktreeIcon
  const title = worktreeTitle(entry, preferences)
  const details = worktreeDetails(entry, activity, unreadable, now)
  const { elapsed } = details
  const summary = [pinned && 'Pinned', details.status, ...details.lines.map((line) => line.text), details.logLine, details.createdLine]
    .filter(Boolean)
    .join(', ')

  return (
    <li
      className='group/worktree relative rounded-md hover:bg-accent data-selected:bg-accent'
      data-selected={selected ? '' : undefined}
    >
      <TooltipTrigger
        handle={tooltip}
        payload={details}
        render={(
          <Button
            variant='ghost'
            disabled={disabled || !canOpen(entry)}
            focusableWhenDisabled
          />
        )}
        className='h-8 w-full justify-start gap-2 px-2 text-left aria-disabled:opacity-50 [&_svg]:size-3.5 aria-[current=true]:font-semibold aria-[current=true]:text-primary'
        aria-current={selected ? 'true' : undefined}
        onClick={onSelect}
      >
        <Icon
          aria-hidden='true'
          className={gitToneClasses[details.tone].icon}
        />
        <span
          className='min-w-0 flex-1 truncate'
          dir='auto'
        >{title}</span>
        <span className='sr-only'>{', ' + summary}</span>
        {elapsed != null && (
          <span
            aria-hidden='true'
            className={cn(
              'w-7 shrink-0 text-right text-[11px] font-normal tabular-nums',
              // The actions button takes this spot while it shows.
              'group-hover/worktree:invisible group-has-focus-visible/worktree:invisible group-has-data-popup-open/worktree:invisible [@media(hover:none)]:invisible',
              ageToneClasses[ageTone(elapsed)]
            )}
          >
            {shortAge(elapsed)}
          </span>
        )}
      </TooltipTrigger>
      <WorktreeActions
        label={title}
        pinned={pinned}
        disabled={disabled}
        onRename={onRename}
        onPin={() => onPin(!pinned)}
        onSplit={canOpen(entry) ? onSplit : undefined}
        onSettings={onSettings}
      />
    </li>
  )
}
