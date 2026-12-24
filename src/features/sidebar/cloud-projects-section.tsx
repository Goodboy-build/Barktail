import { Cloud, Filter } from 'lucide-react'

import type { SplitLayout } from '@/features/logs/log-types'
import type { CloudConnection, CloudProjectConnection } from '@/features/projects/cloud-projects'
import type { CloudLogView, CloudPaneSelection } from '@/lib/bindings'

import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import { SidebarRow } from './sidebar-row'
import { SidebarRowActions } from './sidebar-row-actions'

const connectionLabels = {
  checking: 'Checking Cloud Logging access',
  connected: 'Online',
  offline: 'Cloud Logging unavailable'
}

interface CloudStatusProps {
  connection: CloudConnection
  account?: string
}

function CloudStatus({ connection, account }: CloudStatusProps) {
  const { kind } = connection

  return (
    <Tooltip>
      <TooltipTrigger
        render={<span />}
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
        className='grid max-w-[min(22rem,var(--available-width,100vw))] wrap-anywhere'
      >
        {kind === 'offline' ? connection.message : connectionLabels[kind]}
        {account && <span>{account}</span>}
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
  onEditAccount: (projectId: string, account?: string) => void
  onAddView: (projectId: string) => void
  onEditView: (projectId: string, view: CloudLogView) => void
  onRemoveView: (projectId: string, viewName: string) => void
  onRemoveProject: (projectId: string) => void
}

export function CloudProjectsSection({ projects, selection, busy, onSelect, onSplit, onEditAccount, onAddView, onEditView, onRemoveView, onRemoveProject }: CloudProjectsSectionProps) {
  if (!projects.length) {
    return null
  }

  return (
    <section className='py-2'>
      <h2 className='px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground'>Google Cloud Logging</h2>
      <ul className='sidebar-row-list'>
        {projects.map(({ projectId, account, views, connection }) => {
          const currentView = selection?.projectId === projectId ? selection.viewName : undefined
          const error = connection.kind === 'offline' ? connection.message : undefined
          const sortedViews = [...views].sort((first, second) => first.name.localeCompare(second.name))
          return (
            <SidebarRow
              key={projectId}
              label={projectId}
              selected={currentView === null}
              icon={(
                <CloudStatus
                  connection={connection}
                  account={account}
                />
              )}
              buttonProps={{
                'aria-label': `All logs for ${projectId}, ${connectionLabels[connection.kind]}`,
                'aria-description': [account, error].filter(Boolean).join('. ') || undefined,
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
                  <DropdownMenuItem onClick={() => onEditAccount(projectId, account)}>Edit Cloud account…</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onRemoveProject(projectId)}>Remove from sidebar</DropdownMenuItem>
                </SidebarRowActions>
              )}
            >
              {views.length > 0 && (
                <ul
                  className='sidebar-row-list pt-px pl-4'
                  aria-label={'Saved views for ' + projectId}
                >
                  {sortedViews.map((view) => (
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
