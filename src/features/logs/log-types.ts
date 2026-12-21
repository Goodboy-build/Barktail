import type { CloudLogRange, LogSourceDisplay, StreamedLogLine, ViewerChange } from '@/lib/bindings'

export type { LogSourceDisplay, SplitLayout, TailStatus, TailUpdate, ViewerChange, ViewerDefaults, ViewerSettings, Worktree } from '@/lib/bindings'

export type LogPaneId = string

export type FileAction = (
  | { kind: 'toggleFile', name: string }
  | { kind: 'files', names: string[], enabled: boolean }
) & { searchFiles?: ReadonlySet<string> | null }

export type ViewerAction =
  | Exclude<ViewerChange, { kind: 'files' | 'range' }>
  | { kind: 'toggle', control: 'follow' | 'wrapLines' | 'showTimeline' }
  | FileAction

export type CloudViewerChange = Exclude<ViewerChange, { kind: 'files' }>

export type LogEntry = Omit<StreamedLogLine, 'position'> & {
  id: number
  receivedAt?: number
  observedAt?: number
}

export type LogLine = LogEntry & Pick<StreamedLogLine, 'position'>

export const cloudLogRangeLabels = {
  day: 'Last 24 hours',
  week: 'Last 7 days',
  fortnight: 'Last 14 days',
  month: 'Last 30 days'
} satisfies Record<CloudLogRange, string>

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
] as const satisfies readonly { value: LogSourceDisplay, label: string }[]
