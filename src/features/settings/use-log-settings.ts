import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

import type { LogSettings, SettingsChanges } from '@/lib/bindings'

export type { LogSettings, SettingsChanges } from '@/lib/bindings'

type SettingsTarget = {
  commonDir: string
  name: string
  sshUser: string | null
  worktreeRoot: string | null
}

type SettingsDialog = {
  target: SettingsTarget
  values: LogSettings
}

export function readLogSettings(commonDir: string, worktree: string | null) {
  return invoke<LogSettings>('get_log_settings', {
    commonDir,
    worktree
  })
}

export function useLogSettings() {
  const [dialog, setDialog] = useState<SettingsDialog | null>(null)

  async function open(target: SettingsTarget) {
    const values = await readLogSettings(target.commonDir, target.worktreeRoot)
    setDialog({
      target,
      values
    })
  }

  async function save(changes: SettingsChanges) {
    if (!dialog) {
      return null
    }

    const { target } = dialog
    const saved = await invoke<LogSettings>('save_log_settings', {
      commonDir: target.commonDir,
      worktree: target.worktreeRoot,
      changes,
    })

    setDialog(null)
    return {
      target,
      saved
    }
  }

  return {
    dialog,
    open,
    save,
    close: () => setDialog(null)
  }
}
