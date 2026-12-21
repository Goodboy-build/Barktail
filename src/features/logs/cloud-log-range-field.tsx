import type { CloudLogRange } from '@/lib/bindings'

import { cloudLogRangeLabels } from './log-types'

interface CloudLogRangeFieldProps {
  value: CloudLogRange
  disabled: boolean
  onChange: (range: CloudLogRange) => void
}

export function CloudLogRangeField({ value, disabled, onChange }: CloudLogRangeFieldProps) {
  return (
    <label className='flex items-center justify-between gap-3 py-3 font-medium'>
      Cloud log time range
      <select
        className='h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50'
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.value as CloudLogRange)}
      >
        {Object.entries(cloudLogRangeLabels).map(([range, label]) => (
          <option
            key={range}
            value={range}
          >{label}</option>
        ))}
      </select>
    </label>
  )
}
