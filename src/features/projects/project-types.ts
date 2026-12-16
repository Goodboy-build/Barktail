import type { Repository as SavedRepository, WorktreeEntry, WorktreePreferences } from '@/lib/bindings'

import { remoteHost } from './remote-path'

export type { WorktreeEntry, WorktreePreferences } from '@/lib/bindings'

export type Repository = SavedRepository & {
  restoring?: boolean
  activityError?: string
}
export type WorktreePreferencesByProject = Partial<Record<string, Partial<Record<string, WorktreePreferences>>>>

export function needsReconnect(repository: Repository) {
  return !!(repository.unavailable || repository.activityError) && remoteHost(repository.commonDir) !== null
}

export function canRefreshAutomatically(repository: Repository) {
  return !repository.restoring && !needsReconnect(repository)
}

export function canOpen(entry: WorktreeEntry) {
  return !entry.bare && !entry.missing && !entry.prunable
}

export function gitWorktreeLabel(entry: WorktreeEntry) {
  return entry.detached ? 'Detached HEAD' : entry.branch ?? 'Worktree'
}
