import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'

import type { CloudProjectDialogChange, CloudProjectDialogTarget } from '@/features/projects/cloud-project-dialog'
import type { Repository, WorktreeEntry } from '@/features/projects/project-types'
import type { TerminalDefaults } from '@/lib/bindings'

import { WorkspaceLayout } from '@/features/logs/workspace-layout'
import { CloudProjectDialog } from '@/features/projects/cloud-project-dialog'
import { RemoteRepositoryDialog } from '@/features/projects/remote-repository-dialog'
import { RenameWorktreeDialog } from '@/features/projects/rename-worktree-dialog'
import { useWorkspace } from '@/features/projects/use-workspace'
import { WorkspaceEmptyState } from '@/features/projects/workspace-empty-state'
import { WorkspaceLoadingScreen } from '@/features/projects/workspace-loading-screen'
import { LogDirectorySettings } from '@/features/settings/log-directory-settings'
import { TerminalDefaultsDialog } from '@/features/settings/terminal-defaults-dialog'
import { type SettingsChanges, useLogSettings } from '@/features/settings/use-log-settings'
import { useSettingsShortcut } from '@/features/settings/use-settings-shortcut'
import { WorktreeSidebar } from '@/features/sidebar/worktree-sidebar'

const INITIAL_LOG_READ_TIMEOUT_MS = 5_000
const hasMacTitleBar = isTauri() && navigator.userAgent.includes('Macintosh')

export function App() {
  const settings = useLogSettings()
  const [viewerDefaults, setViewerDefaults] = useState<TerminalDefaults | null>(null)
  const [workspaceVisible, setWorkspaceVisible] = useState(false)
  const [sidebarLoaded, setSidebarLoaded] = useState(false)
  const [initialLogReadTimedOut, setInitialLogReadTimedOut] = useState(false)
  const [remoteDialogOpen, setRemoteDialogOpen] = useState(false)
  const [cloudDialog, setCloudDialog] = useState<CloudProjectDialogTarget | null>(null)
  const [renameTarget, setRenameTarget] = useState<{ commonDir: string
    entry: WorktreeEntry } | null>(null)

  const dialogOpen = settings.dialog !== null || renameTarget !== null || viewerDefaults !== null || remoteDialogOpen || cloudDialog !== null
  const workspace = useWorkspace(!workspaceVisible || dialogOpen)
  const { activeStream, cloud, dialogBusy, repositories, runDialogAction, starting, streams } = workspace
  const cloudSelection = workspace.cloudPanes?.[workspace.activePane] ?? null
  const hasProjects = repositories.length > 0 || cloud.projects.length > 0
  const initialLogsPending = Object.values(streams).some((stream) => stream && !stream.ready)
  const readyToReveal = !starting
    && (!hasProjects || sidebarLoaded)
    && (!initialLogsPending || initialLogReadTimedOut)

  useEffect(() => {
    if (workspaceVisible || starting || !initialLogsPending) {
      return
    }

    // Let the workspace open if a reader stalls during its first scan.
    const timeout = window.setTimeout(() => setInitialLogReadTimedOut(true), INITIAL_LOG_READ_TIMEOUT_MS)
    return () => window.clearTimeout(timeout)
  }, [workspaceVisible, starting, initialLogsPending])

  useEffect(() => {
    if (workspaceVisible || !readyToReveal) {
      return
    }

    // Give the sidebar and log panes a paint before starting the fade.
    let revealFrame = 0
    const paintFrame = requestAnimationFrame(() => {
      revealFrame = requestAnimationFrame(() => setWorkspaceVisible(true))
    })

    return () => {
      cancelAnimationFrame(paintFrame)
      cancelAnimationFrame(revealFrame)
    }
  }, [workspaceVisible, readyToReveal])

  useSettingsShortcut(() => {
    if (workspaceVisible && !dialogOpen && !dialogBusy) {
      void runDialogAction(async () => {
        setViewerDefaults(await invoke<TerminalDefaults>('get_viewer_defaults'))
      })
    }
  })

  function saveViewerDefaults(defaults: TerminalDefaults) {
    void runDialogAction(async () => {
      await workspace.saveViewerDefaults(defaults)
      setViewerDefaults(null)
    })
  }

  function showRemoteRepository() {
    workspace.clearError()
    setRemoteDialogOpen(true)
  }

  function showCloudDialog(target: CloudProjectDialogTarget) {
    workspace.clearError()
    setCloudDialog(target)
  }

  function saveCloudDialog(change: CloudProjectDialogChange) {
    const { projectId } = change
    void runDialogAction(async () => {
      if (change.kind === 'view') {
        const { oldName, name, filter } = change
        const view = await cloud.saveView(projectId, oldName, name, filter)
        if (oldName === null) {
          await workspace.selectCloud(projectId, view.name)
        } else if (oldName !== view.name) {
          await workspace.changeCloudView(projectId, oldName, view.name)
        }
      } else if (change.kind === 'account') {
        await cloud.setAccount(projectId, change.account)
      } else {
        await cloud.connect(projectId, change.account)
        await workspace.selectCloud(projectId, null)
      }

      setCloudDialog(null)
    })
  }

  function openLogSettings(project: Repository, worktreeRoot: string | null = null) {
    void runDialogAction(() => settings.open({
      commonDir: project.commonDir,
      name: project.name,
      sshUser: project.sshUser,
      worktreeRoot,
    }))
  }

  function saveLogSettings(changes: SettingsChanges) {
    void runDialogAction(async () => {
      const result = await settings.save(changes)
      if (result) {
        await workspace.refreshDirectories(result.target.commonDir, result.target.worktreeRoot, result.saved)
      }
    })
  }

  function showRenameWorktree(commonDir: string, entry: WorktreeEntry) {
    workspace.clearError()
    setRenameTarget({
      commonDir,
      entry
    })
  }

  function renameWorktree(name: string | null) {
    if (!renameTarget) {
      return
    }

    const { commonDir, entry } = renameTarget
    void runDialogAction(async () => {
      await workspace.saveWorktreePreferences(commonDir, entry.root, {
        kind: 'rename',
        name
      })

      setRenameTarget(null)
    })
  }

  return (
    <div className='fixed inset-0 flex flex-col bg-frame'>
      {hasMacTitleBar && (!workspaceVisible || !hasProjects) && (
        <div
          className='absolute inset-x-0 top-0 box-content h-titlebar pt-2 select-none'
          data-tauri-drag-region=''
          aria-hidden='true'
        />
      )}
      <main
        className='flex min-h-0 flex-1 flex-col'
        inert={!workspaceVisible}
      >
        {remoteDialogOpen && (
          <RemoteRepositoryDialog
            repositories={repositories}
            onClose={() => setRemoteDialogOpen(false)}
            onAdd={(repository) => {
              setRemoteDialogOpen(false)
              workspace.addRemoteRepository(repository)
            }}
          />
        )}
        {cloudDialog && (
          <CloudProjectDialog
            target={cloudDialog}
            busy={dialogBusy}
            error={workspace.error}
            onClose={() => {
              setCloudDialog(null)
              workspace.clearError()
            }}
            onSave={saveCloudDialog}
          />
        )}
        {viewerDefaults && (
          <TerminalDefaultsDialog
            defaults={viewerDefaults}
            busy={dialogBusy}
            error={workspace.error}
            onClose={() => {
              setViewerDefaults(null)
              workspace.clearError()
            }}
            onSave={saveViewerDefaults}
          />
        )}
        {settings.dialog && (
          <LogDirectorySettings
            settings={settings.dialog.values}
            repositoryId={settings.dialog.target.commonDir}
            repositoryName={settings.dialog.target.name}
            sshUser={settings.dialog.target.sshUser}
            worktreeRoot={settings.dialog.target.worktreeRoot ?? undefined}
            busy={dialogBusy}
            error={workspace.error}
            onClose={() => {
              settings.close()
              workspace.clearError()
            }}
            onSave={saveLogSettings}
          />
        )}
        {renameTarget && (
          <RenameWorktreeDialog
            entry={renameTarget.entry}
            name={workspace.worktreePreferences[renameTarget.commonDir]?.[renameTarget.entry.root]?.name ?? null}
            busy={dialogBusy}
            error={workspace.error}
            onClose={() => {
              setRenameTarget(null)
              workspace.clearError()
            }}
            onSave={renameWorktree}
          />
        )}
        {hasProjects
          ? (
            <div
              className='flex min-h-0 flex-1 pt-2'
              data-tauri-drag-region={hasMacTitleBar ? '' : undefined}
            >
              <WorktreeSidebar
                hasMacTitleBar={hasMacTitleBar}
                repositories={repositories}
                worktreePreferences={workspace.worktreePreferences}
                activeRepositoryId={cloudSelection ? null : activeStream?.worktree?.commonDir ?? null}
                selectedRoot={cloudSelection ? undefined : activeStream?.worktree?.root}
                busy={starting || dialogBusy}
                cloud={{
                  projects: cloud.projects,
                  selection: cloudSelection,
                  onSelect: (projectId, viewName) => void runDialogAction(() => workspace.selectCloud(projectId, viewName)),
                  onSplit: workspace.openCloudSplit,
                  onEditAccount: (projectId, account) => showCloudDialog({
                    kind: 'account',
                    projectId,
                    account
                  }),
                  onAddView: (projectId) => showCloudDialog({
                    kind: 'view',
                    projectId,
                    view: null
                  }),
                  onEditView: (projectId, view) => showCloudDialog({
                    kind: 'view',
                    projectId,
                    view
                  }),
                  onRemoveView: (projectId, viewName) => void runDialogAction(async () => {
                    await cloud.removeView(projectId, viewName)
                    await workspace.changeCloudView(projectId, viewName, null)
                  }),
                  onRemoveProject: (projectId) => void runDialogAction(async () => {
                    await cloud.removeProject(projectId)
                    await workspace.forgetCloud(projectId)
                  })
                }}
                onActivityLoadedChange={setSidebarLoaded}
                onAdd={workspace.addRepository}
                onAddRemote={showRemoteRepository}
                onAddCloud={() => showCloudDialog({ kind: 'connect' })}
                onSelect={workspace.selectWorktree}
                onRename={showRenameWorktree}
                onPin={workspace.pinWorktree}
                onSplit={workspace.openSplit}
                onSettings={openLogSettings}
                onWorktreeSettings={openLogSettings}
                onRefresh={workspace.refreshWorktrees}
                onRemoteActivityFailed={workspace.remoteActivityFailed}
                onRemove={workspace.removeRepository}
              />
              <WorkspaceLayout
                workspace={workspace}
                hasMacTitleBar={hasMacTitleBar}
                shortcutsEnabled={workspaceVisible && !dialogOpen}
              />
            </div>
          )
          : !starting && (
            <WorkspaceEmptyState
              hasProjects={false}
              hasWorktrees={false}
              busy={dialogBusy}
              onAdd={workspace.addRepository}
              onAddRemote={showRemoteRepository}
              onAddCloud={() => showCloudDialog({ kind: 'connect' })}
            />
          )}
        {!dialogOpen && workspace.error && (
          <p
            className='notice mx-2 mb-2 max-h-[30dvh] shrink-0 overflow-auto whitespace-pre-line'
            role='alert'
          >{workspace.error}</p>
        )}
      </main>
      <WorkspaceLoadingScreen exiting={workspaceVisible} />
    </div>
  )
}
