import { useState } from 'react'

import type { LogValueFilter } from './log-value-filter'

import { createDropdownMenuHandle, DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'

import { CloudLogActions } from './cloud-log-actions'
import { CloudLogTree } from './cloud-log-tree'
import { type CloudLogDetailsState, type CloudLogFieldChange, type CloudLogValueAction, formatCloudLogValue, type LogSummaryFields, sameSummaryField } from './cloud-logging'
import { LogText } from './log-text'
import { LogValueFilterItems } from './log-value-filter-items'
import { useClipboardCopy } from './use-clipboard-copy'

interface CloudLogDetailsProps {
  id: string
  text: string
  details: CloudLogDetailsState
  summaryFields?: LogSummaryFields
  onChangeFields: (change: CloudLogFieldChange) => void
  onFilterValue: (filter: LogValueFilter) => void
}

export function CloudLogDetails({ id, text, details, summaryFields, onChangeFields, onFilterValue }: CloudLogDetailsProps) {
  const { copy, status: copyStatus } = useClipboardCopy(2000)
  const [valueMenu] = useState(() => createDropdownMenuHandle<CloudLogValueAction>())
  const { inspection } = details
  const detail = inspection && 'detail' in inspection ? inspection.detail : null
  const continuation = detail?.message.trim().split('\n').slice(1).join('\n')
  const actions = <CloudLogActions
    text={text}
    value={detail?.json}
    expansion={details}
    onChangeFields={onChangeFields}
  />

  return (
    <section
      id={id}
      className='log-details'
      aria-label='Cloud Logging entry'
    >
      <span
        className='sr-only'
        role='status'
      >{copyStatus === 'copied' && 'Value copied to clipboard'}</span>
      {copyStatus === 'failed' && (
        <p
          className='px-3 pt-2 text-xs text-(--error)'
          role='alert'
        >Could not copy the value to the clipboard.</p>
      )}
      {detail
        ? (
          <>
            {continuation && (
              <p className='px-3 pt-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere'>
                <LogText text={continuation} />
              </p>
            )}
            <CloudLogTree
              value={detail.json}
              expansion={details}
              menu={valueMenu}
              onChangeFields={onChangeFields}
              actions={actions}
            />
            <DropdownMenu
              handle={valueMenu}
              modal={false}
            >
              {({ payload }) => {
                if (!payload) {
                  return null
                }

                const { value, path } = payload
                const included = summaryFields?.paths?.some((field) => sameSummaryField(field, path))
                return (
                  <DropdownMenuContent className='w-max'>
                    <DropdownMenuItem
                      disabled={copyStatus === 'copying'}
                      onClick={() => void copy(value.kind === 'string' ? value.value : formatCloudLogValue(value))}
                    >Copy value</DropdownMenuItem>
                    <LogValueFilterItems
                      onFilter={(mode) => onFilterValue({
                        mode,
                        path,
                        json: formatCloudLogValue(value)
                      })}
                    />
                    {summaryFields && path.length > 0 && (
                      <DropdownMenuItem
                        disabled={summaryFields.disabled}
                        onClick={() => summaryFields.onChange(path, !included)}
                      >{included ? 'Remove field from summary line' : 'Add field to summary line'}</DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                )
              }}
            </DropdownMenu>
          </>
        )
        : (
          <div className='flex items-start gap-2 p-2'>
            {inspection && 'error' in inspection
              ? <p
                className='wrap-anywhere text-xs text-(--error)'
                role='alert'
              >{inspection.error}</p>
              : <p
                className='text-xs text-muted-foreground'
                role='status'
              >Loading entry…</p>}
            {actions}
          </div>
        )}
    </section>
  )
}
