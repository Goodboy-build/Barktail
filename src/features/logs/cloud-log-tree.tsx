import { useId } from 'react'
import { ChevronRight } from 'lucide-react'

import type { ReactNode } from 'react'

import { type DropdownMenuHandle, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

import { type CloudLogDetailsState, type CloudLogFieldChange, type CloudLogValue, type CloudLogValueAction, formatCloudLogValue, type SummaryFieldPath } from './cloud-logging'

interface CloudLogTreeProps {
  value: CloudLogValue
  expansion: Pick<CloudLogDetailsState, 'expandAll' | 'toggledFields'>
  menu: DropdownMenuHandle<CloudLogValueAction>
  onChangeFields: (change: CloudLogFieldChange) => void
  actions: ReactNode
}

interface CloudLogNodeProps extends Omit<CloudLogTreeProps, 'actions'> {
  depth: number
  field?: string | number
  path: string
  fieldPath: SummaryFieldPath
}

function CloudLogNode({ value, expansion, menu, onChangeFields, depth, field, path, fieldPath }: CloudLogNodeProps) {
  const valueId = useId()
  const container = value.kind === 'array' || value.kind === 'object' ? value : null
  const hasChildren = Boolean(container?.value.length)
  const open = hasChildren && (depth === 0 || expansion.expandAll !== expansion.toggledFields.has(path))
  const start = value.kind === 'array' ? '[' : '{'
  const end = value.kind === 'array' ? ']' : '}'
  const branchLabel = open ? start : start + '…' + end
  const formatted = hasChildren ? branchLabel : formatCloudLogValue(value)
  const multiline = value.kind === 'string' && /[\r\n]/.test(value.value)
  // Match escaped backslashes first so a literal backslash followed by n stays in the text.
  const label = multiline
    ? formatted.replace(/\\\\|\\r\\n|\\[nrt]/g, (escaped) => {
      if (escaped === '\\\\') {
        return escaped
      }

      return escaped === '\\t' ? '\t' : '\n'
    })
    : formatted

  const entries = open && container && (container.kind === 'object'
    ? container.value
    : container.value.map((child, index) => [index, child] as const))

  const indentation = { paddingInlineStart: `min(${depth * 14}px, 30%)` }

  return (
    <li>
      <div
        className={depth === 0 ? 'flex min-h-6 items-center gap-1' : 'flex items-start gap-1'}
        style={indentation}
      >
        {hasChildren && depth > 0
          ? (
            <button
              type='button'
              className='grid size-4 shrink-0 cursor-pointer place-items-center rounded-sm text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring'
              aria-label={(open ? 'Collapse ' : 'Expand ') + field}
              aria-expanded={open}
              onClick={() => onChangeFields({
                kind: 'toggleField',
                path
              })}
            >
              <ChevronRight
                className={'size-3 motion-safe:transition-transform' + (open ? ' rotate-90' : '')}
                aria-hidden='true'
              />
            </button>
          )
          : <span className='w-4 shrink-0' />}
        <div className={cn('min-w-0 flex-1 wrap-anywhere', multiline && 'flex items-start gap-1')}>
          {field !== undefined && (
            <span className={cn('text-muted-foreground', multiline && 'max-w-[40%] shrink-0')}>{typeof field === 'string' ? JSON.stringify(field) : field}{': '}</span>
          )}
          <DropdownMenuTrigger
            id={valueId}
            aria-label={container ? 'Value actions for ' + (field ?? 'entry') : undefined}
            className={cn('log-value text-(--debug)', multiline && 'min-w-0')}
            handle={menu}
            payload={{
              value,
              path: fieldPath
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
              menu.open(valueId)
            }}
          >{label}</DropdownMenuTrigger>
        </div>
      </div>
      {entries && (
        <>
          <ul>
            {entries.map(([key, child], index) => (
              <CloudLogNode
                key={key}
                value={child}
                expansion={expansion}
                menu={menu}
                onChangeFields={onChangeFields}
                depth={depth + 1}
                field={key}
                path={path + '/' + index}
                fieldPath={[...fieldPath, key]}
              />
            ))}
          </ul>
          <div style={indentation}><span className='ms-5'>{end}</span></div>
        </>
      )}
    </li>
  )
}

export function CloudLogTree({ actions, ...props }: CloudLogTreeProps) {
  return (
    <div className='grid min-w-0 p-2 font-mono text-xs leading-5'>
      <div className='log-json-actions'>{actions}</div>
      <ul
        aria-label='Entry JSON'
        className='col-start-1 row-start-1 min-w-0'
      >
        <CloudLogNode
          {...props}
          depth={0}
          path=''
          fieldPath={[]}
        />
      </ul>
    </div>
  )
}
