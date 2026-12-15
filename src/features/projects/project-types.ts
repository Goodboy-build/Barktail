import type { WorktreeEntry, WorktreePreferences } from '@/lib/bindings'

export type { Repository, WorktreeEntry, WorktreePreferences } from '@/lib/bindings'

export type WorktreePreferencesByProject = Partial<Record<string, Partial<Record<string, WorktreePreferences>>>>

export function canOpen(entry: WorktreeEntry) {
  return !entry.bare && !entry.missing && !entry.prunable
}

export function gitWorktreeLabel(entry: WorktreeEntry) {
  return entry.detached ? 'Detached HEAD' : entry.branch ?? 'Worktree'
}
