import { useEffect, useState } from 'react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'

export function useClipboardCopy(resetAfter?: number) {
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (resetAfter === undefined || (status !== 'copied' && status !== 'failed')) {
      return
    }

    const timer = window.setTimeout(() => setStatus('idle'), resetAfter)
    return () => window.clearTimeout(timer)
  }, [resetAfter, status])

  async function copy(text: string) {
    if (status === 'copying') {
      return
    }

    setStatus('copying')
    try {
      await writeText(text)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }

  return {
    copy,
    status
  }
}
