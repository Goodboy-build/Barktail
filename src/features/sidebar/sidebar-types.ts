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
