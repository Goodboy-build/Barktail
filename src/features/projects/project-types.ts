export type WorktreeEntry = {
  root: string
  branch: string | null
  detached: boolean
  bare: boolean
  locked: boolean
  missing: boolean
  prunable: boolean
}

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
