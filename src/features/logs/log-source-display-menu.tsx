import { FileText } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

import { type LogSourceDisplay, logSourceDisplays } from './log-types'

interface LogSourceDisplayMenuProps {
  value: LogSourceDisplay
  disabled: boolean
  onChange: (value: LogSourceDisplay) => void
}

export function LogSourceDisplayMenu({ value, disabled, onChange }: LogSourceDisplayMenuProps) {
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger
          render={(
            <DropdownMenuTrigger
              disabled={disabled}
              render={(
                <Button
                  variant='ghost'
                  size='icon'
                  className='text-muted-foreground aria-expanded:bg-accent aria-expanded:text-primary aria-disabled:opacity-50'
                />
              )}
            />
          )}
          aria-label='Log filenames'
        >
          <FileText aria-hidden='true' />
        </TooltipTrigger>
        <TooltipContent sideOffset={6}>Log filenames</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align='end'
        sideOffset={6}
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(selected: unknown) => {
            const mode = logSourceDisplays.find((option) => option.value === selected)
            if (mode && mode.value !== value) {
              onChange(mode.value)
            }
          }}
        >
          {logSourceDisplays.map((mode) => (
            <DropdownMenuRadioItem
              key={mode.value}
              value={mode.value}
              closeOnClick
            >{mode.label}</DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
