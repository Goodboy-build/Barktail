import { Tooltip, TooltipContent, type TooltipHandle } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { gitToneClasses, type WorktreeDetails } from './worktree-status'

interface WorktreeTooltipProps {
  handle: TooltipHandle<WorktreeDetails>
}

export function WorktreeTooltip({ handle }: WorktreeTooltipProps) {
  return (
    <Tooltip handle={handle}>
      {({ payload }) => payload && (
        <TooltipContent
          side='right'
          align='start'
          sideOffset={8}
          className='grid w-64 gap-0.5 py-2.5 text-xs/[18px]'
        >
          <div
            className='mb-1 font-semibold [overflow-wrap:anywhere]'
            dir='auto'
          >{payload.heading}</div>
          {payload.status && <div className='text-background/70'>{payload.status}</div>}
          {payload.lines.map((line) => (
            <div
              key={line.text}
              className='flex items-center gap-2'
            >
              <span className={cn('size-2 shrink-0 rounded-full', line.tone ? gitToneClasses[line.tone].dot : 'invisible')} />
              <span>{line.text}</span>
            </div>
          ))}
          {payload.logLine && <div className='pl-4 text-background/70'>{payload.logLine}</div>}
          {payload.createdLine && <div className='pl-4 text-background/70'>{payload.createdLine}</div>}
        </TooltipContent>
      )}
    </Tooltip>
  )
}
