import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

// Only macOS draws the window controls over the app; other platforms keep a native title bar.
const overlayTitleBar = isTauri() && navigator.userAgent.includes('Macintosh')

export function useWindowControls() {
  const [fullscreen, setFullscreen] = useState(false)

  useEffect(() => {
    if (!overlayTitleBar) {
      return
    }

    const appWindow = getCurrentWindow()
    let active = true
    const update = () => {
      void appWindow.isFullscreen().then((value) => {
        if (active) {
          setFullscreen(value)
        }
      }, () => {})
    }

    update()
    window.addEventListener('resize', update)
    return () => {
      active = false
      window.removeEventListener('resize', update)
    }
  }, [])

  return overlayTitleBar && !fullscreen
}
