import type { CloudLogSummary } from './cloud-logging'

type StreamedLogLine = {
  source: string
  text: string
  cloudEntry?: CloudLogSummary
}

export type LogLine = StreamedLogLine & {
  id: number
  receivedAt?: number
}

export type LogSourceDisplay = 'text' | 'icon' | 'hidden'

export type ViewerSettings = {
  follow: boolean
  wrapLines: boolean
  sourceDisplay: LogSourceDisplay
  disabledFiles: string[]
}

export type ViewerChange =
  | { kind: 'follow'
    enabled: boolean }
  | { kind: 'wrapLines'
    enabled: boolean }
  | { kind: 'sourceDisplay'
    display: LogSourceDisplay }
  | { kind: 'files'
    names: string[]
    enabled: boolean }

export type LogPaneId = string
export type SplitLayout = 'side-by-side' | 'stacked'

export type Worktree = {
  commonDir: string
  root: string
  logDirectory: string
  viewer: ViewerSettings
}

export type TailStatus =
  | { kind: 'waitingForDirectory' }
  | { kind: 'watching'
    files: string[]
    warning: string | null }
  | { kind: 'unavailable'
    message: string }

export type TailUpdate = {
  status: TailStatus
  lines: StreamedLogLine[]
}
