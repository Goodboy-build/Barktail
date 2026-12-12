import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ExternalLink, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ReleaseUpdate } from './use-release-update'

interface ReleaseUpdateNoticeProps {
  update: ReleaseUpdate
  onDismiss: () => void
}

export function ReleaseUpdateNotice({ update, onDismiss }: ReleaseUpdateNoticeProps) {
  const [failedToOpen, setFailedToOpen] = useState(false)

  async function viewRelease() {
    try {
      await invoke('open_web_url', { url: update.url })
      setFailedToOpen(false)
    } catch {
      setFailedToOpen(true)
    }
  }

  return (
    <div className='rounded-md border border-border bg-card p-2'>
      <div className='flex items-center justify-between gap-1'>
        <p
          role='status'
          className='text-xs font-medium'
        >Update available</p>
        <Button
          variant='ghost'
          size='icon'
          className='size-6 text-muted-foreground'
          aria-label='Dismiss update notice'
          title='Dismiss update notice'
          onClick={onDismiss}
        >
          <X aria-hidden='true' />
        </Button>
      </div>
      <Button
        variant='ghost'
        className='h-auto px-1 py-1 text-xs text-muted-foreground'
        onClick={() => void viewRelease()}
      >
        View release v{update.version}
        <ExternalLink aria-hidden='true' />
      </Button>
      {failedToOpen && <p
        role='alert'
        className='mt-1 text-xs text-(--error)'
      >Could not open GitHub in your browser.</p>}
    </div>
  )
}
