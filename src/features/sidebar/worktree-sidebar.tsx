import { Tooltip } from '@base-ui/react/tooltip'
import { FolderGit2, GitFork } from 'lucide-react'
import { useState } from 'react'
import type { SplitLayout } from '@/features/logs/log-types'
import { AddRepositoryButton } from '@/features/projects/add-repository-button'
import { ProjectActions } from './project-actions'
import type { Repository, WorktreeEntry, WorktreePreferencesByProject } from '@/features/projects/project-types'
import { useWorktreeActivity } from './use-worktree-activity'
import { OtherWorktrees } from './other-worktrees'
import { WorktreeRow } from './worktree-row'
import { isClean, isRecentlyActive, type WorktreeDetails } from './worktree-status'
import { WorktreeTooltip } from './worktree-tooltip'

/** Which worktrees sit in Recently active, in order, and which are clean enough to fold away. */
interface Placement {
  recent: string[]
  clean: string[]
}

interface WorktreeSidebarProps {
  repositories: Repository[]
  worktreePreferences: WorktreePreferencesByProject
  activeRepositoryId: string | null
  selectedRoot?: string
  busy: boolean
  onAdd: () => void
  onSelect: (repositoryId: string, root: string) => void
  onRename: (repositoryId: string, entry: WorktreeEntry) => void
  onPin: (repositoryId: string, root: string, pinned: boolean) => void
  onSplit: (root: string, layout: SplitLayout) => void
  onSettings: (repository: Repository) => void
  onWorktreeSettings: (repository: Repository, root: string) => void
  onRefresh: (repositoryId: string) => void
  onRemove: (repositoryId: string) => void
}

export function WorktreeSidebar({
  repositories,
  worktreePreferences,
  activeRepositoryId,
  selectedRoot,
  busy,
  onAdd,
  onSelect,
  onRename,
  onPin,
  onSplit,
  onSettings,
  onWorktreeSettings,
  onRefresh,
  onRemove
}: WorktreeSidebarProps) {
  const { activity, failed, checkedAt } = useWorktreeActivity(repositories)
  const [rowTooltip] = useState(() => Tooltip.createHandle<WorktreeDetails>())
  const latest: Placement = {
    recent: Object.values(activity)
      .flatMap((entry) => (entry && isRecentlyActive(checkedAt, entry) ? [entry] : []))
      .sort((a, b) => (b.logsChangedAt ?? 0) - (a.logsChangedAt ?? 0))
      .map((entry) => entry.root),
    clean: Object.values(activity).flatMap((entry) => (entry && isClean(entry) ? [entry.root] : []))
  }
  // While the pointer or keyboard focus is in the sidebar, keep each row in the group and fold it was in,
  // so rows don't move under the cursor or lose focus. Git colours and ages still update.
  const [held, setHeld] = useState<Placement | null>(null)
  const [pointerInside, setPointerInside] = useState(false)
  const [focusInside, setFocusInside] = useState(false)
  const placement = held ?? latest

  function hold(pointer: boolean, focus: boolean) {
    setPointerInside(pointer)
    setFocusInside(focus)
    setHeld(pointer || focus ? (held ?? latest) : null)
  }

  return (
    <aside className='flex w-44 shrink-0 flex-col overflow-hidden border-r border-border bg-card md:w-64'>
      <header className='flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 md:px-4'>
        <GitFork
          className='size-5 shrink-0 text-primary'
          aria-hidden='true'
        />
        <h1 className='text-lg font-semibold'>Barktail</h1>
      </header>
      <Tooltip.Provider delay={400}>
        <nav
          className='min-h-0 flex-1 overflow-y-auto'
          aria-label='Projects and worktrees'
          onPointerEnter={() => hold(true, focusInside)}
          onPointerLeave={() => hold(false, focusInside)}
          onFocus={() => hold(pointerInside, true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              hold(pointerInside, false)
            }
          }}
        >
          {repositories.map((repository) => {
            const { commonDir, name, worktrees, unavailable } = repository
            const preferences = worktreePreferences[commonDir]
            const pinned = worktrees.filter((entry) => preferences?.[entry.root]?.pinned)
            const unpinned = worktrees.filter((entry) => !preferences?.[entry.root]?.pinned)
            const recent = unpinned
              .filter((entry) => placement.recent.includes(entry.root))
              .sort((a, b) => placement.recent.indexOf(a.root) - placement.recent.indexOf(b.root))
            const selectedHere = commonDir === activeRepositoryId ? selectedRoot : undefined
            const other = unpinned.filter((entry) => !recent.includes(entry))
            const groups = [
              { label: 'Pinned', entries: pinned },
              { label: 'Recently active', entries: recent },
              { label: 'Other worktrees', entries: other },
            ].filter((group) => group.entries.length > 0)
            const renderWorktree = (entry: WorktreeEntry) => (
              <WorktreeRow
                key={entry.root}
                entry={entry}
                preferences={preferences?.[entry.root]}
                activity={activity[entry.root]}
                unreadable={!!unavailable || failed.includes(commonDir)}
                now={checkedAt}
                tooltip={rowTooltip}
                selected={entry.root === selectedHere}
                disabled={busy || !!unavailable}
                onSelect={() => onSelect(commonDir, entry.root)}
                onRename={() => onRename(commonDir, entry)}
                onPin={(pinned) => onPin(commonDir, entry.root, pinned)}
                onSplit={(layout) => onSplit(entry.root, layout)}
                onSettings={() => onWorktreeSettings(repository, entry.root)}
              />
            )

            return (
              <section
                key={commonDir}
                className='border-b border-border last:border-b-0'
              >
                <div className='flex items-center gap-2 pt-2 pr-2 pl-3 md:pl-4'>
                  <FolderGit2
                    className='size-4 shrink-0 text-muted-foreground'
                    aria-hidden='true'
                  />
                  <h2
                    className='flex-1 truncate text-sm font-semibold'
                    title={commonDir}
                  >{name}</h2>
                  <ProjectActions
                    name={name}
                    busy={busy}
                    onSettings={() => onSettings(repository)}
                    onRefresh={() => onRefresh(commonDir)}
                    onRemove={() => onRemove(commonDir)}
                  />
                </div>
                {unavailable && (
                  <p
                    className='px-3 pb-2 text-xs text-muted-foreground'
                    title={unavailable}
                  >
                    Repository unavailable
                  </p>
                )}
                <div className='px-2 pb-2'>
                  {groups.map(({ label, entries }) => groups.length > 1 && label === 'Other worktrees' ? (
                    <OtherWorktrees
                      key={label}
                      repositoryId={commonDir}
                      entries={entries}
                      selectedRoot={selectedHere}
                      isClean={(entry) => placement.clean.includes(entry.root)}
                      render={renderWorktree}
                    />
                  ) : groups.length > 1 ? (
                    <section
                      key={label}
                      aria-label={label}
                    >
                      <h3 className='px-2 pt-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase'>
                        {label}
                      </h3>
                      <ul className='space-y-px'>{entries.map(renderWorktree)}</ul>
                    </section>
                  ) : (
                    <ul
                      key={label}
                      className='space-y-px pt-1'
                      aria-label={name}
                    >{entries.map(renderWorktree)}</ul>
                  ))}
                </div>
              </section>
            )
          })}
        </nav>
        <WorktreeTooltip handle={rowTooltip} />
      </Tooltip.Provider>
      <div className='shrink-0 border-t border-border p-2'>
        <AddRepositoryButton
          className='w-full'
          busy={busy}
          onAdd={onAdd}
        />
      </div>
    </aside>
  )
}
