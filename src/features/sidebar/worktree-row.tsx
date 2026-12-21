import { CircleDot, GitBranch, Pin } from 'lucide-react'

import type { WorktreeActivity } from './sidebar-types'
import type { SplitLayout } from '@/features/logs/log-types'

import { type TooltipHandle, TooltipTrigger } from '@/components/ui/tooltip'
import { canOpen, type WorktreeEntry, type WorktreePreferences } from '@/features/projects/project-types'

import { SidebarRow } from './sidebar-row'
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
    <SidebarRow
      label={title}
      selected={selected}
      description={', ' + summary}
      icon={(
        <Icon
          aria-hidden='true'
          className={gitToneClasses[details.tone].icon}
        />
      )}
      metadata={elapsed != null && <span className={ageToneClasses[ageTone(elapsed)]}>{shortAge(elapsed)}</span>}
      buttonProps={{
        disabled: disabled || !canOpen(entry),
        focusableWhenDisabled: true,
        onClick: onSelect
      }}
      renderButton={(button) => (
        <TooltipTrigger
          handle={tooltip}
          payload={details}
          render={button}
        />
      )}
      actions={(
        <WorktreeActions
          label={title}
          pinned={pinned}
          disabled={disabled}
          onRename={onRename}
          onPin={() => onPin(!pinned)}
          onSplit={canOpen(entry) ? onSplit : undefined}
          onSettings={onSettings}
        />
      )}
    />
  )
}
