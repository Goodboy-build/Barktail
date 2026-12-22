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
  shortcutsEnabled: boolean
}

export function CloudLogPane({ workspace, pane, source, project, shortcutsEnabled }: CloudLogPaneProps) {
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
      traceGrouping={view
        ? {
          enabled: view.groupByTrace ?? false,
          onToggle: () => {
            workspace.activatePane(pane)
            workspace.toggleCloudTraceGrouping(source.projectId, view.name)
          }
        }
        : undefined}
      busy={dialogBusy}
      shortcutsEnabled={shortcutsEnabled}
      summaryFields={{
        paths: source.viewName === null ? project.summaryFields : view?.summaryFields,
        disabled: dialogBusy,
        onChange: (path, enabled) => {
          workspace.activatePane(pane)
          workspace.setCloudSummaryField(source.projectId, source.viewName, path, enabled)
        }
      }}
      onRefreshLogs={() => cloud.refresh(pane)}
      onRefreshTimeline={() => cloud.refreshTimeline(pane)}
      onChangeViewer={(change) => workspace.setCloudViewer(pane, change)}
      onClear={() => cloud.clear(pane)}
      onLoadInterval={(interval) => {
        workspace.activatePane(pane)
        void cloud.loadInterval(pane, interval)
      }}
      onLoadNewer={() => void cloud.loadNewer(pane)}
      onLoadOlder={(fill) => void cloud.loadOlder(pane, fill)}
      onReturnToLive={() => cloud.returnToLive(pane)}
      onChangeValueFilter={(filter) => cloud.setValueFilter(pane, filter)}
    />
  )
}
