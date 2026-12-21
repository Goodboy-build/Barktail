import { Cloud, Filter } from 'lucide-react'

import type { SplitLayout } from '@/features/logs/log-types'
import type { CloudConnection, CloudProjectConnection } from '@/features/projects/cloud-projects'
import type { CloudLogView, CloudPaneSelection } from '@/lib/bindings'

import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { SidebarRow } from './sidebar-row'
import { SidebarRowActions } from './sidebar-row-actions'

interface CloudStatusProps {
  projectId: string
  connection: CloudConnection
}

function CloudStatus({ projectId, connection }: CloudStatusProps) {
  const { kind } = connection
  const messages = {
    checking: 'Checking Cloud Logging access',
    connected: 'Online',
    offline: 'Cloud Logging unavailable'
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={<span />}
        role='img'
        aria-label={projectId + ', ' + messages[kind]}
        className='inline-flex shrink-0'
      >
        <Cloud
          className={cn(
            'text-muted-foreground',
            kind === 'connected' && 'text-(--live)',
            kind === 'offline' && 'text-(--error)'
          )}
          aria-hidden='true'
        />
      </TooltipTrigger>
      <TooltipContent
        side='right'
        className='max-w-[min(22rem,var(--available-width,100vw))] wrap-anywhere'
      >
        {connection.kind === 'offline' ? connection.message : messages[kind]}
      </TooltipContent>
    </Tooltip>
  )
}

export interface CloudProjectsSectionProps {
  projects: CloudProjectConnection[]
  selection: CloudPaneSelection | null
  busy: boolean
  onSelect: (projectId: string, viewName: string | null) => void
  onSplit: (projectId: string, viewName: string | null, direction: SplitLayout) => void
  onAddView: (projectId: string) => void
  onEditView: (projectId: string, view: CloudLogView) => void
  onRemoveView: (projectId: string, viewName: string) => void
  onRemoveProject: (projectId: string) => void
}

export function CloudProjectsSection({ projects, selection, busy, onSelect, onSplit, onAddView, onEditView, onRemoveView, onRemoveProject }: CloudProjectsSectionProps) {
  if (!projects.length) {
    return null
  }

  return (
    <section className='py-2'>
      <h2 className='px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground'>Google Cloud Logging</h2>
      <ul className='sidebar-row-list'>
        {projects.map(({ projectId, views, connection }) => {
          const currentView = selection?.projectId === projectId ? selection.viewName : undefined
          return (
            <SidebarRow
              key={projectId}
              label={projectId}
              selected={currentView === null}
              icon={(
                <CloudStatus
                  projectId={projectId}
                  connection={connection}
                />
              )}
              buttonProps={{
                'aria-label': 'All logs for ' + projectId,
                'aria-description': connection.kind === 'offline' ? connection.message : undefined,
                title: projectId,
                disabled: busy,
                onClick: () => onSelect(projectId, null)
              }}
              actions={(
                <SidebarRowActions
                  label={'Actions for ' + projectId}
                  disabled={busy}
                  modal={false}
                  onSplit={(direction) => onSplit(projectId, null, direction)}
                >
                  <DropdownMenuItem onClick={() => onAddView(projectId)}>Add log view…</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onRemoveProject(projectId)}>Remove from sidebar</DropdownMenuItem>
                </SidebarRowActions>
              )}
            >
              {views.length > 0 && (
                <ul
                  className='sidebar-row-list pt-px pl-4'
                  aria-label={'Saved views for ' + projectId}
                >
                  {views.map((view) => (
                    <SidebarRow
                      key={view.name}
                      label={view.name}
                      selected={currentView === view.name}
                      icon={(
                        <Filter
                          className='text-muted-foreground'
                          aria-hidden='true'
                        />
                      )}
                      buttonProps={{
                        title: view.name,
                        disabled: busy,
                        onClick: () => onSelect(projectId, view.name)
                      }}
                      actions={(
                        <SidebarRowActions
                          label={'Actions for ' + view.name + ' in ' + projectId}
                          disabled={busy}
                          modal={false}
                          onSplit={(direction) => onSplit(projectId, view.name, direction)}
                        >
                          <DropdownMenuItem onClick={() => onEditView(projectId, view)}>Edit view…</DropdownMenuItem>
                          <DropdownMenuItem onClick={() => onRemoveView(projectId, view.name)}>Remove view</DropdownMenuItem>
                        </SidebarRowActions>
                      )}
                    />
                  ))}
                </ul>
              )}
            </SidebarRow>
          )
        })}
      </ul>
    </section>
  )
}
