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

export type GitState = {
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
  unpushed: number
  /** Whether the repository has a remote, so a clean worktree can be called pushed. */
  hasRemote: boolean
}

export type WorktreeActivity = {
  root: string
  git: GitState | null
  logsChangedAt: number | null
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

function folderName(root: string) {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root
}

/** The sidebar title: a custom name, else the branch without its first segment, else the folder. */
export function worktreeTitle(entry: WorktreeEntry, preferences?: WorktreePreferences) {
  if (preferences?.name) {
    return preferences.name
  }
  if (entry.detached || !entry.branch) {
    return folderName(entry.root)
  }
  return entry.branch.slice(entry.branch.indexOf('/') + 1) || entry.branch
}
