import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'

import type { CloudPaneSelection, CloudTailUpdate } from '@/lib/bindings'

import { createCloudWorkspace } from './cloud-projects'

export function useCloudProjects(suspendRefresh: boolean) {
  const [workspace] = useState(createCloudWorkspace)
  const projects = useSyncExternalStore(workspace.subscribe, () => workspace.getSnapshot().projects)

  useEffect(() => {
    if (suspendRefresh) {
      return
    }

    const check = () => void workspace.checkConnections()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [workspace, suspendRefresh])

  return {
    ...workspace,
    projects
  }
}

export function useCloudSelection(workspace: ReturnType<typeof useCloudProjects>, pane: string, config: CloudPaneSelection) {
  const { getSnapshot, subscribe } = workspace
  const current = useSyncExternalStore(subscribe, () => getSnapshot().selections[pane])
  return current?.projectId === config.projectId && current.viewName === config.viewName && current.range === config.range
    ? current
    : undefined
}

export function useCloudTail(workspace: ReturnType<typeof useCloudProjects>, pane: string, config: CloudPaneSelection, filter?: string) {
  const { select, close, refresh, setTimeline, tailUpdate } = workspace
  const { projectId, viewName, range } = config
  const showTimeline = config.viewer?.showTimeline ?? false
  const selection = useCloudSelection(workspace, pane, config)
  const selectionId = selection?.id
  const tailId = selection?.mode === 'tail' ? selection.id : undefined
  const polling = selection?.mode === 'poll'
  const operations = useRef(Promise.resolve())
  const nextId = useRef(0)

  useEffect(() => {
    select(pane, projectId, viewName, range)
    return () => close(pane)
    // Editing a saved query reopens the same source with the new filter.
  }, [close, filter, pane, projectId, range, select, viewName])

  useEffect(() => {
    if (selectionId !== undefined) {
      setTimeline(pane, showTimeline)
    }
  }, [pane, selectionId, setTimeline, showTimeline])

  useEffect(() => {
    if (tailId === undefined || !projectId) {
      return
    }

    const id = `${tailId}:${++nextId.current}`
    let active = true
    const onUpdate = new Channel<CloudTailUpdate>((update) => {
      if (active) {
        tailUpdate(pane, tailId, update)
      }
    })

    // Keep an older start from replacing its successor after a quick switch.
    const started = operations.current.then(async () => {
      if (!active) {
        return
      }

      try {
        await invoke('start_cloud_tail', {
          pane,
          id,
          projectId,
          viewName,
          onUpdate
        })
      } catch {
        if (active) {
          tailUpdate(pane, tailId, {
            kind: 'finished',
            error: {
              kind: 'request',
              message: 'Could not start live tail. Barktail will check for new entries periodically.'
            }
          })
        }
      }
    })

    return () => {
      active = false
      onUpdate.onmessage = () => {}

      operations.current = started.then(() => invoke<void>('stop_cloud_tail', {
        pane,
        id
      })).catch(() => {})
    }
  }, [pane, projectId, tailId, tailUpdate, viewName])

  useEffect(() => {
    if (polling) {
      const interval = window.setInterval(() => refresh(pane, false), 5000)
      return () => window.clearInterval(interval)
    }
  }, [pane, polling, refresh])

}
