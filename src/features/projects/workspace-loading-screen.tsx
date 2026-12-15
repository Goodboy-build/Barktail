import { useState } from 'react'

import './workspace-loading-screen.css'

interface WorkspaceLoadingScreenProps {
  exiting: boolean
}

export function WorkspaceLoadingScreen({ exiting }: WorkspaceLoadingScreenProps) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) {
    return null
  }

  return (
    <div
      className='workspace-loading'
      data-exiting={exiting ? '' : undefined}
      aria-hidden={exiting || undefined}
      onAnimationEnd={(event) => {
        if (exiting && event.target === event.currentTarget) {
          setDismissed(true)
        }
      }}
    >
      <div className='workspace-loading-content'>
        <div
          className='workspace-loading-mascot'
          aria-hidden='true'
        >
          <div className='workspace-loading-dog'>
            <div className='workspace-loading-dog-tail' />
            <div className='workspace-loading-dog-body' />
          </div>
        </div>
        <h1 className='workspace-loading-title'>Barktail</h1>
        <p
          className='workspace-loading-status'
          role='status'
        >
          <span
            className='workspace-loading-indicator'
            aria-hidden='true'
          >
            <span />
            <span />
            <span />
          </span>
          Restoring workspace…
        </p>
      </div>
    </div>
  )
}
