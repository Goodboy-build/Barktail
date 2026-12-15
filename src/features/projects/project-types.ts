export type WorktreeEntry = {
  root: string
  head: string | null
  branch: string | null
  detached: boolean
  bare: boolean
  locked: boolean
  missing: boolean
  prunable: boolean
}

export type WorktreePreferences = {
  name: string | null
  pinned: boolean
}

export type WorktreePreferencesByProject = Partial<Record<string, Partial<Record<string, WorktreePreferences>>>>

export type Repository = {
  commonDir: string
  name: string
  worktrees: WorktreeEntry[]
  initialRoot: string | null
  unavailable: string | null
}

export function canOpen(entry: WorktreeEntry) {
  return !entry.bare && !entry.missing && !entry.prunable
}

export function gitWorktreeLabel(entry: WorktreeEntry) {
  return entry.detached ? 'Detached HEAD' : entry.branch ?? 'Worktree'
}
