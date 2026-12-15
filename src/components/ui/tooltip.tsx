import {
  Tooltip as TooltipPrimitive,
  type TooltipProviderProps,
  type TooltipRootProps,
  type TooltipTriggerProps
} from '@base-ui/react/tooltip'

import { cn } from '@/lib/utils'

const createTooltipHandle = TooltipPrimitive.createHandle
type TooltipHandle<Payload> = TooltipPrimitive.Handle<Payload>

function TooltipProvider({ delay = 100, ...props }: TooltipProviderProps) {
  return (
    <TooltipPrimitive.Provider
      data-slot='tooltip-provider'
      delay={delay}
      {...props}
    />
  )
}

function Tooltip<Payload>(props: TooltipRootProps<Payload>) {
  return (
    <TooltipPrimitive.Root
      data-slot='tooltip'
      {...props}
    />
  )
}

function TooltipTrigger<Payload>(props: TooltipTriggerProps<Payload>) {
  return (
    <TooltipPrimitive.Trigger
      data-slot='tooltip-trigger'
      {...props}
    />
  )
}

interface TooltipContentProps extends TooltipPrimitive.Popup.Props,
  Pick<TooltipPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset'>,
  Pick<TooltipPrimitive.Portal.Props, 'keepMounted'> {
}

function TooltipContent({
  className,
  side = 'top',
  sideOffset = 4,
  align = 'center',
  alignOffset = 0,
  keepMounted,
  children,
  ...props
}: TooltipContentProps) {
  return (
    <TooltipPrimitive.Portal keepMounted={keepMounted}>
      <TooltipPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
        className='isolate z-50 data-anchor-hidden:invisible'
      >
        <TooltipPrimitive.Popup
          data-slot='tooltip-content'
          role='tooltip'
          className={cn(
            'z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background',
            'motion-safe:transition-[opacity,scale] motion-safe:duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0',
            className
          )}
          {...props}
        >
          {children}
          <TooltipPrimitive.Arrow
            className={cn(
              'z-50 size-2.5 rotate-45 rounded-[2px] bg-foreground',
              'data-[side=bottom]:-top-1 data-[side=top]:-bottom-1',
              'data-[side=left]:-right-1 data-[side=right]:-left-1',
              'data-[side=inline-start]:-end-1 data-[side=inline-end]:-start-1'
            )}
          />
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  )
}

export { createTooltipHandle, Tooltip, TooltipContent, type TooltipHandle, TooltipProvider, TooltipTrigger }
