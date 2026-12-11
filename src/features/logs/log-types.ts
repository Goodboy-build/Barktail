export type LogLine = {
  id: number
  source: string
  text: string
}

export type ViewerSettings = {
  follow: boolean
  wrapLines: boolean
  disabledFiles: string[]
}

export type ViewerChange =
  | { kind: 'follow', enabled: boolean }
  | { kind: 'wrapLines', enabled: boolean }
  | { kind: 'files', names: string[], enabled: boolean }

export type Worktree = {
  root: string
  logDirectory: string
  viewer: ViewerSettings
}

export type TailStatus =
  | { kind: 'waitingForDirectory' }
  | { kind: 'watching', files: string[], warning: string | null }
  | { kind: 'unavailable', message: string }

export type TailUpdate = {
  status: TailStatus
  lines: Omit<LogLine, 'id'>[]
}
