import { Tooltip } from '@base-ui/react/tooltip'
import { ArrowDownToLine, Eraser, TextWrap } from 'lucide-react'
import { Button } from '@/components/ui/button'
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

interface WorktreeLogPanelProps {
  worktree: Worktree
  status: TailStatus | null
  lines: LogLine[]
  busy: boolean
  compact: boolean
  onChangeViewer: (change: ViewerChange) => void
  onClear: () => void
}

export function WorktreeLogPanel({ worktree, status, lines, busy, compact, onChangeViewer, onClear }: WorktreeLogPanelProps) {
  const disabledFiles = new Set(worktree.viewer.disabledFiles)
  const visibleLines = disabledFiles.size === 0 ? lines : lines.filter((line) => !disabledFiles.has(line.source))
  const files = status?.kind === 'watching' ? status.files : []
  const warning = status?.kind === 'watching' ? status.warning : status?.kind === 'unavailable' ? status.message : null
  const controls = [
    { label: 'Follow latest', Icon: ArrowDownToLine, pressed: worktree.viewer.follow, disabled: busy, activate: () => onChangeViewer({ kind: 'follow', enabled: !worktree.viewer.follow }) },
    { label: 'Wrap lines', Icon: TextWrap, pressed: worktree.viewer.wrapLines, disabled: busy, activate: () => onChangeViewer({ kind: 'wrapLines', enabled: !worktree.viewer.wrapLines }) },
    { label: 'Clear logs', Icon: Eraser, disabled: lines.length === 0, activate: onClear },
  ]

  return (
    <>
      {compact ? (
        <p
          className='mb-2 truncate px-1 font-mono text-xs text-muted-foreground'
          title={worktree.logDirectory}
        >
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

      <section
        className='viewer'
        aria-label='Worktree logs'
      >
        <div className='flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-1 text-xs'>
          {files.length > 0 ? (
            <LogSourcePicker
              files={files}
              disabledFiles={disabledFiles}
              busy={busy}
              onChange={(names, enabled) => onChangeViewer({ kind: 'files', names, enabled })}
            />
          ) : (
            <p
              role='status'
              className='flex min-h-8 items-center gap-2'
            >
              <span
                aria-hidden='true'
                className='status-dot'
              />
              {statusLabel(status)}
            </p>
          )}
          <div
            className='ml-auto flex items-center gap-1'
            role='group'
            aria-label='Log controls'
          >
            <Tooltip.Provider>
              {controls.map(({ label, Icon, pressed, disabled, activate }) => (
                <Tooltip.Root key={label}>
                  <Tooltip.Trigger
                    render={<Button
                      variant='ghost'
                      size='icon'
                      disabled={disabled}
                      focusableWhenDisabled
                    />}
                    aria-label={label}
                    aria-pressed={pressed}
                    className='text-muted-foreground aria-pressed:bg-accent aria-pressed:text-primary aria-disabled:opacity-50'
                    onClick={activate}
                  >
                    <Icon aria-hidden='true' />
                  </Tooltip.Trigger>
                  <Tooltip.Portal>
                    <Tooltip.Positioner
                      sideOffset={6}
                      className='z-30'
                    >
                      <Tooltip.Popup className='rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground shadow-md'>
                        {label}
                      </Tooltip.Popup>
                    </Tooltip.Positioner>
                  </Tooltip.Portal>
                </Tooltip.Root>
              ))}
            </Tooltip.Provider>
          </div>
        </div>
        {warning && <p
          className='notice m-2'
          role='status'
        >{warning}</p>}
        {visibleLines.length > 0 ? (
          <LogViewer
            lines={visibleLines}
            follow={worktree.viewer.follow}
            wrapLines={worktree.viewer.wrapLines}
          />
        ) : status?.kind === 'watching' && (
          <div className='log-empty'>
            {files.length === 0
              ? 'Barktail watches for .log files in this directory and up to two folder levels below it.'
              : files.every((file) => disabledFiles.has(file))
                ? 'Choose a file to show its logs.'
                : 'New lines from visible files will appear here.'}
          </div>
        )}
      </section>
    </>
  )
}
