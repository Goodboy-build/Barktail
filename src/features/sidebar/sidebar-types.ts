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

/** Which worktrees sit in Recently active, newest first, and which are clean enough to fold away. */
export type Placement = {
  recent: string[]
  clean: string[]
}

export type ActivityByRoot = Partial<Record<string, WorktreeActivity>>
