export type GitState = {
  staged: number
  unstaged: number
  untracked: number
  conflicted: number
  unpushed: number
  hasRemote: boolean
}

export type WorktreeActivity = {
  root: string
  git: GitState | null
  logsChangedAt: number | null
  createdAt: number | null
}

export type Placement = {
  recent: ReadonlyMap<string, number>
  clean: ReadonlySet<string>
}

export type ActivityByRoot = Partial<Record<string, WorktreeActivity>>
