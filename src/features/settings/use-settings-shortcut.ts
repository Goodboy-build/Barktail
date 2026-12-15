import { useEffect, useEffectEvent } from 'react'
import { useHotkeys } from 'react-hotkeys-hook'
import { isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export function useSettingsShortcut(open: () => void) {
  const openFromMenu = useEffectEvent(open)
  useEffect(() => {
    if (!isTauri()) {
      return
    }

    const subscription = listen('open-settings', () => openFromMenu()).catch((error) => {
      console.error('Could not listen for the Settings menu.', error)
    })

    return () => {
      void subscription.then((unlisten) => unlisten?.())
    }
  }, [])

  // The macOS application menu normally handles this before the webview.
  useHotkeys('mod+comma', open, {
    enableOnFormTags: true,
    ignoreEventWhen: (event) => event.defaultPrevented || event.isComposing || event.repeat,
    preventDefault: true,
  })
}
