import { AppToolbar } from '@/components/app-toolbar'
import { useLogStream } from '@/features/logs/use-log-stream'
import { WorktreeLogPanel } from '@/features/logs/worktree-log-panel'
import { canOpen, type Repository } from '@/features/projects/project-types'
import { useWorkspace } from '@/features/projects/use-workspace'
import { WorkspaceEmptyState } from '@/features/projects/workspace-empty-state'
import { WorktreeSidebar } from '@/features/projects/worktree-sidebar'
import { LogDirectorySettings } from '@/features/settings/log-directory-settings'
import { useLogSettings, type SettingsChanges } from '@/features/settings/use-log-settings'

export function App() {
  const settings = useLogSettings()
  const stream = useLogStream()
  const { worktree } = stream
  const selectedRoot = worktree?.root
  const workspace = useWorkspace({
    start: stream.start,
    stop: stream.stop,
    selectedRoot,
  }, settings.dialog !== null)
  const { busy, repository, repositories, runAction } = workspace

  function openLogSettings(project: Repository) {
    const worktreeRoot = project.commonDir === workspace.activeRepositoryId ? selectedRoot ?? null : null
    void runAction(() => settings.open({
      commonDir: project.commonDir,
      name: project.name,
      worktreeRoot,
    }))
  }

  function saveLogSettings(changes: SettingsChanges) {
    void runAction(async () => {
      const result = await settings.save(changes)
      if (!result || !worktree) return

      const { target, saved } = result
      const matchesActiveStream =
        target.commonDir === workspace.activeRepositoryId && target.worktreeRoot === worktree.root
      if (!matchesActiveStream || saved.effectiveDirectory === worktree.logDirectory) return

      try {
        await stream.start(worktree.root)
      } catch (error) {
        throw new Error('Settings saved, but Barktail could not restart the log stream. ' + String(error), { cause: error })
      }
    })
  }

  return (
    <main className='flex h-dvh flex-col'>
      <AppToolbar
        busy={busy}
        onAdd={workspace.addRepository}
      />
      {settings.dialog && (
        <LogDirectorySettings
          settings={settings.dialog.values}
          repositoryName={settings.dialog.target.name}
          worktreeRoot={settings.dialog.target.worktreeRoot ?? undefined}
          busy={busy}
          error={workspace.error}
          onClose={() => {
            settings.close()
            workspace.clearError()
          }}
          onSave={saveLogSettings}
        />
      )}
      {!settings.dialog && workspace.error && (
        <p className='notice mx-4 mt-2 whitespace-pre-line' role='alert'>{workspace.error}</p>
      )}

      <div className='flex min-h-0 flex-1'>
        {repositories.length > 0 && (
          <WorktreeSidebar
            repositories={repositories}
            activeRepositoryId={workspace.activeRepositoryId}
            selectedRoot={selectedRoot}
            busy={busy}
            onSelect={workspace.selectWorktree}
            onSettings={openLogSettings}
            onRefresh={workspace.refreshWorktrees}
            onRemove={workspace.removeRepository}
          />
        )}
        <div className='flex min-w-0 flex-1 flex-col p-3 md:p-4'>
          {worktree && repository ? (
            <WorktreeLogPanel
              key={worktree.logDirectory}
              worktree={worktree}
              status={stream.status}
              lines={stream.lines}
              busy={busy}
              onChangeViewer={(change) => { void runAction(() => stream.updateViewer(change)) }}
              onClear={stream.clear}
            />
          ) : (
            <WorkspaceEmptyState
              starting={workspace.starting}
              hasProjects={repositories.length > 0}
              hasWorktrees={repositories.some((entry) => !entry.unavailable && entry.worktrees.some(canOpen))}
            />
          )}
        </div>
      </div>
    </main>
  )
}
