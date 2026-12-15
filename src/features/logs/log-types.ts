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

export const logSourceDisplays = [
  {
    value: 'text',
    label: 'Text'
  },
  {
    value: 'icon',
    label: 'Icon'
  },
  {
    value: 'hidden',
    label: 'Hidden'
  },
] as const

export type LogSourceDisplay = typeof logSourceDisplays[number]['value']

export type ViewerDefaults = {
  follow: boolean
  wrapLines: boolean
  sourceDisplay: LogSourceDisplay
}

export type ViewerSettings = ViewerDefaults & {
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
