import { useState } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, createDropdownMenuHandle } from '@/components/ui/dropdown-menu'
import { CloudLogActions } from './cloud-log-actions'
import { CloudLogTree } from './cloud-log-tree'
import { formatCloudLogValue, type CloudLogDetailsState, type CloudLogFieldChange, type CloudLogValue } from './cloud-logging'
import { LogText } from './log-text'
import type { LogLine } from './log-types'
import { useClipboardCopy } from './use-clipboard-copy'

interface CloudLogDetailsProps {
  id: string
  line: LogLine
  details: CloudLogDetailsState
  onChangeFields: (change: CloudLogFieldChange) => void
}

export function CloudLogDetails({ id, line, details, onChangeFields }: CloudLogDetailsProps) {
  const { copy, status: copyStatus } = useClipboardCopy(2000)
  const [valueMenu] = useState(() => createDropdownMenuHandle<CloudLogValue>())
  const { inspection } = details
  const detail = inspection && 'detail' in inspection ? inspection.detail : null
  const continuation = detail?.message.trim().split('\n').slice(1).join('\n')
  const actions = <CloudLogActions
    text={line.text}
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
      {detail ? (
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
            {({ payload }) => payload && (
              <DropdownMenuContent className='w-max'>
                <DropdownMenuItem
                  disabled={copyStatus === 'copying'}
                  onClick={() => void copy(payload.kind === 'string' ? payload.value : formatCloudLogValue(payload))}
                >Copy value</DropdownMenuItem>
              </DropdownMenuContent>
            )}
          </DropdownMenu>
        </>
      ) : (
        <div className='flex items-start gap-2 p-2'>
          {inspection && 'error' in inspection ? <p
            className='wrap-anywhere text-xs text-(--error)'
            role='alert'
          >{inspection.error}</p> : <p
            className='text-xs text-muted-foreground'
            role='status'
          >Loading entry…</p>}
          {actions}
        </div>
      )}
    </section>
  )
}
