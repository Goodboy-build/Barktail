import type { CloudProjectConnection } from '@/features/projects/cloud-projects'
import type { Workspace } from '@/features/projects/use-workspace'
import type { CloudPane } from '@/features/projects/workspace-panes'

import { useCloudSelection } from '@/features/projects/use-cloud-projects'

import { CloudProjectLogs } from './cloud-project-logs'

interface CloudLogPaneProps {
  workspace: Workspace
  pane: string
  source: CloudPane
  project: CloudProjectConnection
  clearShortcutEnabled: boolean
}

export function CloudLogPane({ workspace, pane, source, project, clearShortcutEnabled }: CloudLogPaneProps) {
  const { cloud, dialogBusy } = workspace
  const view = project.views.find(({ name }) => name === source.viewName)
  const selection = useCloudSelection(cloud, pane, source)
  if (!selection) {
    return (
      <div className='viewer'>
        <p
          className='log-empty'
          role='status'
        >Loading Cloud logs…</p>
      </div>
    )
  }

  return (
    <CloudProjectLogs
      key={selection.id}
      selection={selection}
      connection={project.connection}
      viewer={source.viewer}
      filter={view?.filter}
      busy={dialogBusy}
      clearShortcutEnabled={clearShortcutEnabled}
      summaryFields={{
        paths: workspace.summaryFields?.[pane],
        disabled: dialogBusy,
        onChange: (path, enabled) => workspace.setSummaryField(pane, path, enabled)
      }}
      onRefresh={() => cloud.refresh(pane)}
      onChangeRange={(range) => workspace.setCloudRange(pane, range)}
      onChangeViewer={(change) => workspace.setCloudViewer(pane, change)}
      onClear={() => cloud.clear(pane)}
      onLoadOlder={() => void cloud.loadOlder(pane)}
      onReturnToLive={() => cloud.returnToLive(pane)}
    />
  )
}
