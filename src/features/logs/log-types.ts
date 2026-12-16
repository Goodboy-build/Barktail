import type { LogSourceDisplay, StreamedLogLine, ViewerChange } from '@/lib/bindings'

export type { LogSourceDisplay, SplitLayout, TailStatus, TailUpdate, ViewerChange, ViewerDefaults, ViewerSettings, Worktree } from '@/lib/bindings'

export type LogPaneId = string

export type FileAction = (
  | { kind: 'toggleFile', name: string }
  | { kind: 'files', names: string[], enabled: boolean }
) & { searchFiles?: ReadonlySet<string> | null }

export type ViewerAction =
  | Exclude<ViewerChange, { kind: 'files' }>
  | { kind: 'toggle', control: 'follow' | 'wrapLines' }
  | FileAction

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
