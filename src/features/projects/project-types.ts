import type { Repository as SavedRepository, WorktreeEntry, WorktreePreferences } from '@/lib/bindings'

export type { WorktreeEntry, WorktreePreferences } from '@/lib/bindings'

export type Repository = SavedRepository & { restoring?: boolean }
export type WorktreePreferencesByProject = Partial<Record<string, Partial<Record<string, WorktreePreferences>>>>

export function canOpen(entry: WorktreeEntry) {
  return !entry.bare && !entry.missing && !entry.prunable
}

export function gitWorktreeLabel(entry: WorktreeEntry) {
  return entry.detached ? 'Detached HEAD' : entry.branch ?? 'Worktree'
}
