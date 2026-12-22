import { ChevronDown, ChevronUp, X } from 'lucide-react'

import type { Ref } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

interface LogSearchBarProps {
  inputRef: Ref<HTMLInputElement>
  query: string
  matchCount: number
  currentMatch: number
  onChange: (query: string) => void
  onMove: (direction: -1 | 1) => void
  onClose: () => void
}

export function LogSearchBar({ inputRef, query, matchCount, currentMatch, onChange, onMove, onClose }: LogSearchBarProps) {
  let status = ''
  if (query) {
    status = matchCount ? `${matchCount} matching ${matchCount === 1 ? 'row' : 'rows'}` : 'No matches'
    if (currentMatch >= 0) {
      status = `${currentMatch + 1} of ${matchCount}`
    }
  }

  return (
    <div
      role='search'
      aria-label='Log content'
      className='flex shrink-0 flex-wrap items-center gap-1 border-b border-border bg-card p-1.5'
    >
      <Input
        ref={inputRef}
        type='search'
        aria-label='Find in logs'
        placeholder='Find in logs'
        autoComplete='off'
        spellCheck={false}
        className='h-7 min-w-20 flex-1 text-xs'
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            onMove(event.shiftKey ? -1 : 1)
          }
        }}
      />
      <div className='ml-auto flex items-center gap-0.5'>
        <span
          role='status'
          className='px-1 text-xs text-muted-foreground tabular-nums'
        >{status}</span>
        <Button
          variant='ghost'
          size='icon'
          className='size-6 text-muted-foreground'
          type='button'
          aria-label='Previous matching row'
          title='Previous matching row (Shift+Enter)'
          disabled={!matchCount}
          onClick={() => onMove(-1)}
        >
          <ChevronUp aria-hidden='true' />
        </Button>
        <Button
          variant='ghost'
          size='icon'
          className='size-6 text-muted-foreground'
          type='button'
          aria-label='Next matching row'
          title='Next matching row (Enter)'
          disabled={!matchCount}
          onClick={() => onMove(1)}
        >
          <ChevronDown aria-hidden='true' />
        </Button>
        <Button
          variant='ghost'
          size='icon'
          className='size-6 text-muted-foreground'
          type='button'
          aria-label='Close log search'
          title='Close log search (Esc)'
          onClick={onClose}
        >
          <X aria-hidden='true' />
        </Button>
      </div>
    </div>
  )
}
