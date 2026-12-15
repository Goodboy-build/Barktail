import { Tooltip } from '@base-ui/react/tooltip'
import { cn } from '@/lib/utils'
import { gitToneClasses, type WorktreeDetails } from './worktree-status'

interface WorktreeTooltipProps {
  handle: Tooltip.Handle<WorktreeDetails>
}

export function WorktreeTooltip({ handle }: WorktreeTooltipProps) {
  return (
    <Tooltip.Root handle={handle}>
      {({ payload }) => payload && (
        <Tooltip.Portal>
          <Tooltip.Positioner
            side='right'
            align='start'
            sideOffset={8}
            className='z-30'
          >
            <Tooltip.Popup className='popover-surface grid w-64 gap-0.5 rounded-md border border-border bg-card px-3 py-2.5 text-xs/[18px] shadow-xl shadow-black/60'>
              <div
                className='mb-1 font-semibold [overflow-wrap:anywhere]'
                dir='auto'
              >{payload.heading}</div>
              {payload.status && <div className='text-muted-foreground'>{payload.status}</div>}
              {payload.lines.map((line) => (
                <div
                  key={line.text}
                  className='flex items-center gap-2'
                >
                  <span className={cn('size-2 shrink-0 rounded-full', line.tone ? gitToneClasses[line.tone].dot : 'invisible')} />
                  <span>{line.text}</span>
                </div>
              ))}
              {payload.logLine && <div className='pl-4 text-muted-foreground'>{payload.logLine}</div>}
              {payload.createdLine && <div className='pl-4 text-muted-foreground'>{payload.createdLine}</div>}
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      )}
    </Tooltip.Root>
  )
}
