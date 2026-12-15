import type { LogSourceDisplay, StreamedLogLine, ViewerChange } from '@/lib/bindings'

export type { LogSourceDisplay, SplitLayout, TailStatus, TailUpdate, ViewerChange, ViewerDefaults, ViewerSettings, Worktree } from '@/lib/bindings'

export type LogPaneId = string

export type ViewerAction =
  | ViewerChange
  | { kind: 'toggle', control: 'follow' | 'wrapLines' }
  | { kind: 'toggleFile', name: string }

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
] as const satisfies readonly { value: LogSourceDisplay, label: string }[]
