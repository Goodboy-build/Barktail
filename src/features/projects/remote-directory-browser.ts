import { invoke } from '@tauri-apps/api/core'

import type { RemoteDirectory } from '@/lib/bindings'

export function childFolderPath(path: string, name: string) {
  return (path === '/' ? path : path + '/') + name
}

export function createRemoteDirectoryLookup() {
  let latestRequest = 0

  return {
    invalidate() {
      latestRequest++
    },
    async list(host: string, folder: string) {
      const request = ++latestRequest
      let result: { directory: RemoteDirectory | null, error: string }
      try {
        result = {
          directory: await invoke<RemoteDirectory>('browse_remote_directory', {
            host,
            folder
          }),
          error: ''
        }
      } catch (error) {
        result = {
          directory: null,
          error: error instanceof Error ? error.message : String(error)
        }
      }

      return request === latestRequest ? result : null
    }
  }
}
