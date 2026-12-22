import type { SplitLayout } from '@/features/logs/log-types'

import { DropdownMenuItem } from '@/components/ui/dropdown-menu'

import { SidebarRowActions } from './sidebar-row-actions'

interface WorktreeActionsProps {
  label: string
  pinned: boolean
  disabled: boolean
  onRename: () => void
  onPin: () => void
  onSplit?: (layout: SplitLayout) => void
  onSettings: () => void
}

export function WorktreeActions({ label, pinned, disabled, onRename, onPin, onSplit, onSettings }: WorktreeActionsProps) {
  return (
    <SidebarRowActions
      label={'Worktree actions for ' + label}
      title='Worktree actions'
      disabled={disabled}
      onSplit={onSplit}
    >
      <DropdownMenuItem onClick={onRename}>Rename…</DropdownMenuItem>
      <DropdownMenuItem onClick={onPin}>{pinned ? 'Unpin worktree' : 'Pin worktree'}</DropdownMenuItem>
      <DropdownMenuItem onClick={onSettings}>Log directory override…</DropdownMenuItem>
    </SidebarRowActions>
  )
}
