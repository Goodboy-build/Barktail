import { Eraser } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { LogSourcePicker } from './log-source-picker'
import { LogViewer } from './log-viewer'
import type { LogLine, TailStatus, ViewerChange, Worktree } from './log-types'

function statusLabel(status: TailStatus | null) {
  switch (status?.kind) {
    case 'waitingForDirectory':
      return 'Waiting for log directory'
    case 'unavailable':
      return 'Log directory unavailable'
    case 'watching':
      return 'Waiting for log files'
    default:
      return 'Starting log reader'
  }
}

export function WorktreeLogPanel({ worktree, status, lines, busy, compact, onChangeViewer, onClear }: {
  worktree: Worktree
  status: TailStatus | null
  lines: LogLine[]
  busy: boolean
  compact: boolean
  onChangeViewer: (change: ViewerChange) => void
  onClear: () => void
}) {
  const disabledFiles = new Set(worktree.viewer.disabledFiles)
  const visibleLines = disabledFiles.size === 0 ? lines : lines.filter((line) => !disabledFiles.has(line.source))
  const files = status?.kind === 'watching' ? status.files : []
  const warning = status?.kind === 'watching' ? status.warning : status?.kind === 'unavailable' ? status.message : null

  return (
    <>
      {compact ? (
        <p className='mb-2 truncate px-1 font-mono text-xs text-muted-foreground' title={worktree.logDirectory}>
          <span className='sr-only'>Log directory </span>{worktree.logDirectory}
        </p>
      ) : (
        <dl className='worktree'>
          <div>
            <dt>Worktree</dt>
            <dd title={worktree.root}>{worktree.root}</dd>
          </div>
          <div>
            <dt>Log directory</dt>
            <dd title={worktree.logDirectory}>{worktree.logDirectory}</dd>
          </div>
        </dl>
      )}

      <section className='viewer' aria-label='Worktree logs'>
        <div className='flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-1 text-xs'>
          {files.length > 0 ? (
            <LogSourcePicker
              files={files}
              disabledFiles={disabledFiles}
              busy={busy}
              onChange={(names, enabled) => onChangeViewer({ kind: 'files', names, enabled })}
            />
          ) : (
            <p role='status' className='flex min-h-8 items-center gap-2'>
              <span aria-hidden='true' className='status-dot' />
              {statusLabel(status)}
            </p>
          )}
          <div className='flex flex-wrap items-center gap-x-3 gap-y-1'>
            <label className='flex cursor-pointer items-center gap-2 whitespace-nowrap text-muted-foreground'>
              <Checkbox
                checked={worktree.viewer.follow}
                disabled={busy}
                onCheckedChange={(enabled) => onChangeViewer({ kind: 'follow', enabled })}
              />
              Follow latest
            </label>
            <label className='flex cursor-pointer items-center gap-2 whitespace-nowrap text-muted-foreground'>
              <Checkbox
                checked={worktree.viewer.wrapLines}
                disabled={busy}
                onCheckedChange={(enabled) => onChangeViewer({ kind: 'wrapLines', enabled })}
              />
              Wrap lines
            </label>
            <Button
              variant='ghost'
              className='h-8 gap-1.5 px-2 text-xs'
              title='Clear log history in Barktail'
              disabled={lines.length === 0}
              onClick={onClear}
            >
              <Eraser aria-hidden='true' />
              Clear logs
            </Button>
          </div>
        </div>
        {warning && <p className='notice m-2' role='status'>{warning}</p>}
        {visibleLines.length > 0 ? (
          <LogViewer lines={visibleLines} follow={worktree.viewer.follow} wrapLines={worktree.viewer.wrapLines} />
        ) : (
          <div className='log-empty'>
            {files.length === 0
              ? 'Barktail will start streaming when .log files appear in this directory.'
              : files.every((file) => disabledFiles.has(file))
                ? 'Choose a file to show its logs.'
                : 'New lines from visible files will appear here.'}
          </div>
        )}
      </section>
    </>
  )
}
