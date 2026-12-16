import { useId, useMemo, useRef, useSyncExternalStore } from 'react'
import { useHotkeys } from 'react-hotkeys-hook'
import { ArrowDownToLine, Eraser, Info, TextWrap, X } from 'lucide-react'

import type { LogHistory } from './log-history'
import type { FileAction, TailStatus, ViewerAction } from './log-types'
import type { Stream } from './use-log-streams'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { remoteHost } from '@/features/projects/remote-path'

import { createLogFileMatcher, includeSearchMatches, updateLogFileSearch } from './log-file-search'
import { LogSourceDisplayMenu } from './log-source-display-menu'
import { LogSourcePicker } from './log-source-picker'
import { LogViewer } from './log-viewer'

const clearLogsShortcut = navigator.userAgent.includes('Macintosh')
  ? {
    label: '⌘K',
    keys: 'Meta+K'
  }
  : {
    label: 'Ctrl+K',
    keys: 'Control+K'
  }

function statusLabel(status: TailStatus | null, root: string) {
  switch (status?.kind) {
    case 'waitingForDirectory':
      return 'Waiting for log directory'
    case 'unavailable':
      return remoteHost(root) ? 'Remote logs unavailable' : 'Log directory unavailable'
    case 'watching':
      return 'Waiting for log files'
    default:
      return 'Starting log reader'
  }
}

function emptyLogMessage(fileCount: number, matchCount: number, visibleFileCount: number) {
  if (fileCount === 0) {
    return 'Barktail watches for .log files in this directory and up to two folder levels below it.'
  }

  if (matchCount === 0) {
    return 'No log files match the filter.'
  }

  if (visibleFileCount === 0) {
    return 'Choose a file to show its logs.'
  }

  return 'New lines from visible files will appear here.'
}

function historyLabel(history: LogHistory) {
  if (history.loading) {
    return history.loading === 'older' ? 'Loading older lines…' : 'Loading newer lines…'
  }

  return history.older.size ? 'Viewing history' : 'Start of history'
}

interface WorktreeLogPanelProps {
  stream: Stream
  busy: boolean
  clearShortcutEnabled: boolean
  onChangeViewer: (action: ViewerAction) => void
  onClear: () => void
}

export function WorktreeLogPanel({ stream, busy, clearShortcutEnabled, onChangeViewer, onClear }: WorktreeLogPanelProps) {
  const { worktree, feed, setFilter } = stream
  const { status, lines, filter, filterError, selection, history, scrolledUp, followRequest } = useSyncExternalStore(feed.subscribe, feed.getSnapshot, feed.getSnapshot)
  const browsing = history && !history.live ? history : null
  const paused = scrolledUp || !!browsing
  const following = worktree.viewer.follow && !paused
  const pathsId = useId()
  const filePickerTrigger = useRef<HTMLButtonElement>(null)
  const fileStatus = useRef<HTMLParagraphElement>(null)
  const search = filter.query.trim().toLowerCase()
  const matchesFile = useMemo(() => createLogFileMatcher(search), [search])
  const files = status?.kind === 'watching' ? status.files : []
  const matchingFiles = search ? files.filter(matchesFile) : files
  const { selectedFiles } = worktree.viewer

  const visibleFileCount = selection
    ? matchingFiles.reduce((count, file) => selection.has(file) ? count + 1 : count, 0)
    : matchingFiles.length

  const visibleLines = useMemo(() => {
    if (history) {
      return history.lines
    }

    if (!selection) {
      return lines
    }

    return lines.filter(({ source }) => selection.has(source))
  }, [lines, selection, history])

  function setQuery(query: string) {
    setFilter(updateLogFileSearch(filter, query, files, lines, selectedFiles))
  }

  function changeFiles(action: FileAction) {
    const next = includeSearchMatches(filter, action)
    if (next !== filter) {
      setFilter(next)
      // Selecting a new match in a search alone only changes that search.
      if (selectedFiles === null) {
        return
      }
    }

    onChangeViewer({
      ...action,
      searchFiles: filter.files
    })
  }

  let warning = browsing?.error ?? filterError ?? null
  if (!warning) {
    if (status?.kind === 'watching') {
      warning = status.warning
    } else if (status?.kind === 'unavailable') {
      warning = status.message
    }
  }

  const canClear = lines.length > 0 || history !== null
  const canLoadOlder = visibleFileCount > 0 && (!history || !!history.error)

  useHotkeys('mod+k', onClear, {
    enabled: clearShortcutEnabled && canClear,
    enableOnFormTags: true,
    ignoreEventWhen: (event) => event.defaultPrevented || event.isComposing || event.repeat,
    preventDefault: true,
    useKey: true,
  })

  const controls = [
    {
      label: 'Follow latest',
      tooltip: paused ? 'Scroll to latest and follow' : undefined,
      Icon: ArrowDownToLine,
      pressed: following,
      disabled: busy,
      activate: () => {
        if (paused || !worktree.viewer.follow) {
          stream.returnToLive()
          if (worktree.viewer.follow) {
            return
          }
        }

        onChangeViewer({
          kind: 'toggle',
          control: 'follow'
        })
      }
    },
    {
      label: 'Wrap lines',
      Icon: TextWrap,
      pressed: worktree.viewer.wrapLines,
      disabled: busy,
      activate: () => onChangeViewer({
        kind: 'toggle',
        control: 'wrapLines'
      })
    },
    {
      label: 'Clear logs',
      Icon: Eraser,
      disabled: !canClear,
      shortcut: clearShortcutEnabled ? clearLogsShortcut : undefined,
      activate: onClear,
    },
  ]

  return (
    <section
      className='viewer @container/log-viewer'
      aria-label='Worktree logs'
    >
      <div className='flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card py-1 ps-1 pe-3 text-xs @max-[14rem]/log-viewer:gap-1 @max-[14rem]/log-viewer:pe-1'>
        <div className='flex min-w-0 items-center gap-1'>
          <Tooltip>
            <TooltipTrigger
              render={(
                <Button
                  variant='ghost'
                  size='icon'
                />
              )}
              aria-label='Worktree paths'
              aria-describedby={pathsId}
              className='text-muted-foreground @max-[14rem]/log-viewer:size-6'
            >
              <Info aria-hidden='true' />
            </TooltipTrigger>
            <TooltipContent
              id={pathsId}
              side='bottom'
              align='start'
              sideOffset={6}
              keepMounted
              className='block max-w-[min(36rem,var(--available-width,100vw))] py-2'
            >
              <dl className='grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1'>
                <dt className='text-background/70'>Worktree</dt>
                <dd className='font-mono wrap-anywhere'>{worktree.root}</dd>
                <dt className='text-background/70'>Log directory</dt>
                <dd className='font-mono wrap-anywhere'>{worktree.logDirectory}</dd>
              </dl>
            </TooltipContent>
          </Tooltip>
          {files.length > 0
            ? (
              <LogSourcePicker
                fileCount={files.length}
                matchingFiles={matchingFiles}
                visibleFileCount={visibleFileCount}
                selectedFiles={selection}
                query={filter.query}
                busy={busy}
                triggerRef={filePickerTrigger}
                onQueryChange={setQuery}
                onToggle={(name) => changeFiles({
                  kind: 'toggleFile',
                  name
                })}
                onChange={(names, enabled) => changeFiles({
                  kind: 'files',
                  names,
                  enabled
                })}
              />
            )
            : (
              <p
                ref={fileStatus}
                role='status'
                tabIndex={-1}
                className='flex min-h-8 min-w-0 items-center gap-2'
              >
                <span
                  aria-hidden='true'
                  className='status-dot'
                />
                <span className='wrap-anywhere'>{statusLabel(status, worktree.root)}</span>
              </p>
            )}
          {search && (
            <Button
              variant='ghost'
              size='icon'
              aria-label='Clear file filter'
              title='Clear file filter'
              className='text-muted-foreground @max-[14rem]/log-viewer:size-6'
              onClick={() => {
                setQuery('')
                const focusTarget = filePickerTrigger.current ?? fileStatus.current
                focusTarget?.focus()
              }}
            >
              <X aria-hidden='true' />
            </Button>
          )}
        </div>
        <div
          className='ml-auto flex items-center gap-1 @max-[14rem]/log-viewer:[&>button]:size-6'
          role='group'
          aria-label='Log controls'
        >
          <LogSourceDisplayMenu
            value={worktree.viewer.sourceDisplay}
            disabled={busy}
            onChange={(display) => onChangeViewer({
              kind: 'sourceDisplay',
              display
            })}
          />
          {controls.map(({ label, tooltip, Icon, pressed, disabled, shortcut, activate }) => (
            <Tooltip key={label}>
              <TooltipTrigger
                render={(
                  <Button
                    variant='ghost'
                    size='icon'
                    disabled={disabled}
                    focusableWhenDisabled
                  />
                )}
                aria-label={label}
                aria-keyshortcuts={shortcut?.keys}
                aria-pressed={pressed}
                className='text-muted-foreground aria-pressed:bg-accent aria-pressed:text-primary aria-disabled:opacity-50'
                onClick={activate}
              >
                <Icon aria-hidden='true' />
              </TooltipTrigger>
              <TooltipContent sideOffset={6}>
                {tooltip ?? label}
                {shortcut && <kbd className='rounded-sm bg-background/15 px-1 font-mono'>{shortcut.label}</kbd>}
              </TooltipContent>
            </Tooltip>
          ))}
        </div>
      </div>
      {warning && <p
        className='notice m-2 max-h-32 overflow-auto whitespace-pre-line'
        role='status'
      >{warning}</p>}
      {(lines.length > 0 || visibleLines.length > 0) && (
        <LogViewer
          lines={visibleLines}
          retainedLines={lines}
          history={history}
          followRequest={followRequest}
          scrolledUp={scrolledUp}
          onScrolledUpChange={stream.setScrolledUp}
          onLoadHistory={stream.loadHistory}
          following={following}
          wrapLines={worktree.viewer.wrapLines}
          sourceDisplay={worktree.viewer.sourceDisplay}
        />
      )}
      {visibleLines.length === 0 && status?.kind === 'watching' && (
        <div
          className='log-empty'
          onWheel={(event) => {
            if (event.deltaY < 0 && canLoadOlder) {
              void stream.loadHistory('older')
            }
          }}
        >
          {history && !history.error ? historyLabel(history) : emptyLogMessage(files.length, matchingFiles.length, visibleFileCount)}
          {canLoadOlder && (
            <Button
              variant='ghost'
              className='mt-2 justify-self-center text-xs'
              onClick={() => void stream.loadHistory('older')}
            >{history?.error ? 'Retry loading older logs' : 'Load older logs'}</Button>
          )}
        </div>
      )}
    </section>
  )
}
