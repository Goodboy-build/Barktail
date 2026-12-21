import type { LogValueFilter } from './log-value-filter'

import { DropdownMenuItem } from '@/components/ui/dropdown-menu'

interface LogValueFilterItemsProps {
  onFilter: (mode: LogValueFilter['mode']) => void
}

export function LogValueFilterItems({ onFilter }: LogValueFilterItemsProps) {
  return (
    <>
      <DropdownMenuItem onClick={() => onFilter('show')}>Show matching entries</DropdownMenuItem>
      <DropdownMenuItem onClick={() => onFilter('hide')}>Hide matching entries</DropdownMenuItem>
    </>
  )
}
