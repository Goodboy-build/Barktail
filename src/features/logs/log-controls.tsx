import { useHotkeys } from 'react-hotkeys-hook'
import { ArrowDownToLine, Eraser, TextWrap } from 'lucide-react'

import type { LogSourceDisplay } from './log-types'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { LogSourceDisplayMenu } from './log-source-display-menu'

const clearLogsShortcut = navigator.userAgent.includes('Macintosh')
  ? {
    label: '⌘K',
    keys: 'Meta+K'
  }
  : {
    label: 'Ctrl+K',
    keys: 'Control+K'
  }

interface LogControlsProps {
  following: boolean
  paused: boolean
  wrapLines: boolean
  sourceDisplay: LogSourceDisplay
  busy: boolean
  canClear: boolean
  clearShortcutEnabled: boolean
  onFollow: () => void
  onWrap: () => void
  onSourceDisplay: (display: LogSourceDisplay) => void
  onClear: () => void
}

export function LogControls({ following, paused, wrapLines, sourceDisplay, busy, canClear, clearShortcutEnabled, onFollow, onWrap, onSourceDisplay, onClear }: LogControlsProps) {
  useHotkeys('mod+k', onClear, {
    enabled: clearShortcutEnabled && canClear,
    enableOnFormTags: true,
    ignoreEventWhen: (event) => event.defaultPrevented || event.isComposing || event.repeat,
    preventDefault: true,
    useKey: true
  })

  const controls = [
    {
      label: 'Follow latest',
      tooltip: paused ? 'Scroll to latest and follow' : undefined,
      Icon: ArrowDownToLine,
      pressed: following,
      disabled: busy,
      activate: onFollow
    },
    {
      label: 'Wrap lines',
      Icon: TextWrap,
      pressed: wrapLines,
      disabled: busy,
      activate: onWrap
    },
    {
      label: 'Clear logs',
      Icon: Eraser,
      disabled: !canClear,
      shortcut: clearShortcutEnabled ? clearLogsShortcut : undefined,
      activate: onClear
    }
  ]

  return (
    <div
      className='ml-auto flex items-center gap-1 @max-[14rem]/log-viewer:[&>button]:size-6'
      role='group'
      aria-label='Log controls'
    >
      <LogSourceDisplayMenu
        value={sourceDisplay}
        disabled={busy}
        onChange={onSourceDisplay}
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
  )
}
