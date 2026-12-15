import { useMemo } from 'react'
import { Check, ClipboardX, Copy, ListChevronsDownUp, ListChevronsUpDown, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { CloudLogDetailsState, CloudLogFieldChange, CloudLogValue } from './cloud-logging'
import { useClipboardCopy } from './use-clipboard-copy'

interface CloudLogActionsProps {
  text: string
  value?: CloudLogValue
  expansion: Pick<CloudLogDetailsState, 'expandAll' | 'toggledFields'>
  onChangeFields: (change: CloudLogFieldChange) => void
}

interface JsonActionProps {
  label: string
  tooltip?: string
  icon: LucideIcon
  disabled?: boolean
  onClick: () => void
}

function JsonAction({ label, tooltip = label, icon: Icon, disabled, onClick }: JsonActionProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Button
          variant='ghost'
          size='icon'
          className='size-6 text-muted-foreground [&_svg]:size-3.5'
          disabled={disabled}
          focusableWhenDisabled
        />}
        aria-label={label}
        delay={150}
        onClick={onClick}
      >
        <Icon aria-hidden='true' />
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  )
}

function branchCount(value: CloudLogValue): number {
  if (value.kind === 'array' && value.value.length > 0) {
    return value.value.reduce((count, child) => count + branchCount(child), 1)
  }
  if (value.kind === 'object' && value.value.length > 0) {
    return value.value.reduce((count, [, child]) => count + branchCount(child), 1)
  }
  return 0
}

export function CloudLogActions({ text, value, expansion, onChangeFields }: CloudLogActionsProps) {
  const { copy, status } = useClipboardCopy(2000)
  const nestedFieldCount = useMemo(() => value ? Math.max(0, branchCount(value) - 1) : 0, [value])
  const allExpanded = expansion.expandAll
    ? expansion.toggledFields.size === 0
    : expansion.toggledFields.size === nestedFieldCount
  const CopyIcon = status === 'copied' ? Check : status === 'failed' ? ClipboardX : Copy
  const feedback = status === 'copied' ? 'JSON copied to clipboard' : status === 'failed' ? 'Could not copy JSON to the clipboard' : ''

  return (
    <div
      className='ml-auto flex shrink-0 items-center gap-0.5'
      role='group'
      aria-label='JSON actions'
    >
      {nestedFieldCount > 0 && (
        <JsonAction
          label={allExpanded ? 'Collapse nested fields' : 'Expand nested fields'}
          icon={allExpanded ? ListChevronsDownUp : ListChevronsUpDown}
          onClick={() => onChangeFields({ kind: allExpanded ? 'collapseAll' : 'expandAll' })}
        />
      )}
      <JsonAction
        label='Copy JSON'
        tooltip={feedback || undefined}
        icon={CopyIcon}
        disabled={status === 'copying'}
        onClick={() => void copy(text)}
      />
      <span
        className='sr-only'
        role='status'
      >{feedback}</span>
    </div>
  )
}
