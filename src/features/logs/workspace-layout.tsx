import type { Workspace } from '@/features/projects/use-workspace'
import type { CloudPaneSelection } from '@/lib/bindings'

import { canOpen } from '@/features/projects/project-types'
import { useCloudTail } from '@/features/projects/use-cloud-projects'

import { LogPane } from './log-pane'
import { minimumPaneSize, type PaneLayout } from './pane-layout'
import { SplitLogPanes } from './split-log-panes'
import { usePaneDrag } from './use-pane-drag'

interface WorkspaceLayoutProps {
  workspace: Workspace
  hasMacTitleBar: boolean
  clearShortcutEnabled: boolean
}

interface CloudLogReaderProps {
  cloud: Workspace['cloud']
  pane: string
  source: CloudPaneSelection
  filter?: string
}

function CloudLogReader({ cloud, pane, source, filter }: CloudLogReaderProps) {
  useCloudTail(cloud, pane, source, filter)
  return null
}

export function WorkspaceLayout({ workspace, hasMacTitleBar, clearShortcutEnabled }: WorkspaceLayoutProps) {
  const { cloud, cloudPanes, layout, repositories, starting } = workspace
  const paneDrag = usePaneDrag(starting, workspace.movePane)
  const minimum = layout.kind === 'split' ? minimumPaneSize(layout) : undefined
  const hasWorktrees = repositories.some((entry) => !entry.unavailable && entry.worktrees.some(canOpen))

  function renderLayout(node: PaneLayout, atTop = true) {
    if (node.kind === 'pane') {
      return (
        <LogPane
          key={node.id}
          workspace={workspace}
          pane={node.id}
          atTop={atTop}
          paneDrag={paneDrag}
          hasWorktrees={hasWorktrees}
          hasMacTitleBar={hasMacTitleBar}
          clearShortcutEnabled={clearShortcutEnabled}
        />
      )
    }

    return (
      <SplitLogPanes
        key={node.id}
        split={node}
        busy={starting}
        onResize={(percent) => workspace.resizeSplit(node.id, percent)}
      >
        {[renderLayout(node.first, atTop), renderLayout(node.second, atTop && node.direction !== 'stacked')]}
      </SplitLogPanes>
    )
  }

  return (
    <div className='min-h-0 min-w-0 flex-1 overflow-auto px-2 pb-2'>
      {/* Keep Cloud readers mounted when splitting or moving a pane changes its parent. */}
      {!starting && Object.entries(cloudPanes ?? {}).map(([pane, source]) => {
        const project = cloud.projects.find(({ projectId }) => projectId === source.projectId)
        const view = project?.views.find(({ name }) => name === source.viewName)
        if (!project || (source.viewName !== null && !view)) {
          return null
        }

        return (
          <CloudLogReader
            key={pane}
            cloud={cloud}
            pane={pane}
            source={source}
            filter={view?.filter}
          />
        )
      })}
      <div
        className='flex h-full'
        style={{
          minWidth: minimum?.width,
          minHeight: minimum?.height
        }}
      >
        {!starting && renderLayout(layout)}
      </div>
    </div>
  )
}
