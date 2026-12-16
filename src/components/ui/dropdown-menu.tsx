import {
  Menu as MenuPrimitive,
  type MenuItemProps,
  type MenuRadioGroupProps,
  type MenuRadioItemProps,
  type MenuRootProps,
  type MenuTriggerProps
} from '@base-ui/react/menu'
import { Check } from 'lucide-react'

import { cn } from '@/lib/utils'

const createDropdownMenuHandle = MenuPrimitive.createHandle
type DropdownMenuHandle<Payload> = MenuPrimitive.Handle<Payload>

const menuItemClass = 'flex cursor-default items-center gap-1.5 rounded-md px-2 py-1.5 text-xs outline-none select-none data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50'

function DropdownMenu<Payload>(props: MenuRootProps<Payload>) {
  return (
    <MenuPrimitive.Root
      data-slot='dropdown-menu'
      {...props}
    />
  )
}

function DropdownMenuTrigger<Payload>(props: MenuTriggerProps<Payload>) {
  return (
    <MenuPrimitive.Trigger
      data-slot='dropdown-menu-trigger'
      {...props}
    />
  )
}

interface DropdownMenuContentProps extends MenuPrimitive.Popup.Props,
  Pick<MenuPrimitive.Positioner.Props, 'align' | 'alignOffset' | 'side' | 'sideOffset'> {}

function DropdownMenuContent({
  align = 'start',
  alignOffset = 0,
  side = 'bottom',
  sideOffset = 4,
  className,
  ...props
}: DropdownMenuContentProps) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        className='isolate z-50 outline-none data-anchor-hidden:invisible'
        align={align}
        alignOffset={alignOffset}
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          data-slot='dropdown-menu-content'
          className={cn(
            'popover-surface z-50 max-h-(--available-height) w-(--anchor-width) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-card p-1 text-foreground shadow-md ring-1 ring-foreground/10 outline-none data-closed:overflow-hidden',
            'motion-safe:transition-[opacity,scale,--scrollbar-thumb] motion-safe:duration-100 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0',
            className
          )}
          {...props}
        />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  )
}

function DropdownMenuItem({ className, ...props }: MenuItemProps) {
  return (
    <MenuPrimitive.Item
      data-slot='dropdown-menu-item'
      className={cn(menuItemClass, className)}
      {...props}
    />
  )
}

function DropdownMenuRadioGroup(props: MenuRadioGroupProps) {
  return (
    <MenuPrimitive.RadioGroup
      data-slot='dropdown-menu-radio-group'
      {...props}
    />
  )
}

function DropdownMenuRadioItem({ className, children, ...props }: MenuRadioItemProps) {
  return (
    <MenuPrimitive.RadioItem
      data-slot='dropdown-menu-radio-item'
      className={cn(menuItemClass, className)}
      {...props}
    >
      <span className='pointer-events-none size-3.5 shrink-0'>
        <MenuPrimitive.RadioItemIndicator>
          <Check
            aria-hidden='true'
            className='size-3.5'
          />
        </MenuPrimitive.RadioItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  )
}

export {
  createDropdownMenuHandle,
  DropdownMenu,
  DropdownMenuContent,
  type DropdownMenuHandle,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
}
