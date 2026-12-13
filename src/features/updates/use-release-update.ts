import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

export interface ReleaseUpdate {
  version: string
  url: string
}

let startupCheck: Promise<ReleaseUpdate | null> | undefined

export function useReleaseUpdate() {
  const [update, setUpdate] = useState<ReleaseUpdate | null>(null)

  useEffect(() => {
    let mounted = true
    startupCheck ??= invoke<ReleaseUpdate | null>('check_for_update').catch(() => null)
    void startupCheck.then((release) => {
      if (mounted) {
        setUpdate(release)
      }
    })
    return () => {
      mounted = false
    }
  }, [])

  return { update, dismissUpdate: () => setUpdate(null) }
}
