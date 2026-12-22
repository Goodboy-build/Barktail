import type { LogValueFilter } from './log-value-filter'

import { DropdownMenuItem } from '@/components/ui/dropdown-menu'

interface LogValueMenuItemsProps {
  copying: boolean
  onCopy: () => void
  onFilter: (mode: LogValueFilter['mode']) => void
}

export function LogValueMenuItems({ copying, onCopy, onFilter }: LogValueMenuItemsProps) {
  return (
    <>
      <DropdownMenuItem
        disabled={copying}
        onClick={onCopy}
      >
        Copy value
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => onFilter('show')}>Show matching entries</DropdownMenuItem>
      <DropdownMenuItem onClick={() => onFilter('hide')}>Hide matching entries</DropdownMenuItem>
    </>
  )
}
