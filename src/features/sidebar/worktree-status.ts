import { canOpen, gitWorktreeLabel, type WorktreeEntry, type WorktreePreferences } from '@/features/projects/project-types'
import type { ActivityByRoot, GitState, Placement, WorktreeActivity } from './sidebar-types'

export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

export type GitTone = 'changes' | 'staged' | 'unpushed' | 'clean' | 'unknown'
export type AgeTone = 'fresh' | 'recent' | 'old'

export type DetailLine = {
  tone?: GitTone
  text: string
}

/** What a worktree row shows, and the details its tooltip adds. */
export type WorktreeDetails = {
  heading: string
  status?: string
  lines: DetailLine[]
  logLine: string | null
  tone: GitTone
  /** Milliseconds since the newest log file changed, or null without log files. */
  elapsed: number | null
}

/** Tailwind classes per Git tone: the row icon's colour and the tooltip dot's fill. */
export const gitToneClasses: Record<GitTone, { icon: string, dot: string }> = {
  changes: { icon: 'text-(--git-changes)', dot: 'bg-(--git-changes)' },
  staged: { icon: 'text-(--git-staged)', dot: 'bg-(--git-staged)' },
  unpushed: { icon: 'text-(--git-unpushed)', dot: 'bg-(--git-unpushed)' },
  clean: { icon: 'text-muted-foreground', dot: 'bg-muted-foreground' },
  unknown: { icon: 'text-muted-foreground/40', dot: 'bg-muted-foreground/40' },
}

export const ageToneClasses: Record<AgeTone, string> = {
  fresh: 'font-bold text-foreground',
  recent: 'text-(--age-recent)',
  old: 'text-muted-foreground',
}

const AGE_UNITS = [
  { ms: DAY_MS, short: 'd', one: 'day', many: 'days' },
  { ms: HOUR_MS, short: 'h', one: 'hour', many: 'hours' },
  { ms: MINUTE_MS, short: 'm', one: 'minute', many: 'minutes' },
]

function plural(count: number, one: string, many: string) {
  return count + ' ' + (count === 1 ? one : many)
}

function folderName(root: string) {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root
}

/** The sidebar title: a custom name, else the branch without its first segment, else the folder. */
export function worktreeTitle(entry: WorktreeEntry, preferences?: WorktreePreferences) {
  if (preferences?.name) {
    return preferences.name
  }
  if (entry.detached || !entry.branch) {
    return folderName(entry.root)
  }
  return entry.branch.slice(entry.branch.indexOf('/') + 1) || entry.branch
}

/** Logs that changed within a day count as recently active. */
export function isRecentlyActive(now: number, activity?: WorktreeActivity) {
  return activity?.logsChangedAt != null && now - activity.logsChangedAt < DAY_MS
}

export function gitTone(git: GitState): GitTone {
  if (git.unstaged + git.untracked + git.conflicted > 0) {
    return 'changes'
  }
  if (git.staged > 0) {
    return 'staged'
  }
  if (git.unpushed > 0) {
    return 'unpushed'
  }
  return 'clean'
}

/** A worktree is clean once Git reports nothing uncommitted, untracked or unpushed. */
export function isClean(activity?: WorktreeActivity) {
  return !!activity?.git && gitTone(activity.git) === 'clean'
}

/** Where each worktree belongs right now, from the latest activity read. */
export function placementOf(activity: ActivityByRoot, now: number): Placement {
  const entries = Object.values(activity).flatMap((entry) => entry ? [entry] : [])
  return {
    recent: entries
      .filter((entry) => isRecentlyActive(now, entry))
      .sort((a, b) => (b.logsChangedAt ?? 0) - (a.logsChangedAt ?? 0))
      .map((entry) => entry.root),
    clean: entries.filter((entry) => isClean(entry)).map((entry) => entry.root),
  }
}

/** Splits a project's worktrees into Pinned, Recently active (in placement order) and the rest. */
export function groupWorktrees(
  worktrees: WorktreeEntry[],
  preferences: Partial<Record<string, WorktreePreferences>> | undefined,
  placement: Placement
) {
  const pinned = worktrees.filter((entry) => preferences?.[entry.root]?.pinned)
  const unpinned = worktrees.filter((entry) => !preferences?.[entry.root]?.pinned)
  const recent = unpinned
    .filter((entry) => placement.recent.includes(entry.root))
    .sort((a, b) => placement.recent.indexOf(a.root) - placement.recent.indexOf(b.root))
  const other = unpinned.filter((entry) => !recent.includes(entry))
  return { pinned, recent, other }
}

export function worktreeStatus(entry: WorktreeEntry) {
  if (entry.bare) {
    return 'Bare repository'
  }
  if (entry.missing) {
    return 'Missing'
  }
  if (entry.prunable) {
    return 'Unavailable'
  }
  if (entry.locked) {
    return 'Locked'
  }
}

function describeGit(entry: WorktreeEntry, git: GitState): DetailLine[] {
  const lines: DetailLine[] = []
  if (git.conflicted) {
    lines.push({ tone: 'changes', text: plural(git.conflicted, 'file with conflicts', 'files with conflicts') })
  }
  if (git.staged) {
    lines.push({ tone: 'staged', text: plural(git.staged, 'file staged', 'files staged') })
  }
  if (git.unstaged) {
    lines.push({ tone: 'changes', text: plural(git.unstaged, 'file changed, not staged', 'files changed, not staged') })
  }
  if (git.untracked) {
    lines.push({ tone: 'changes', text: plural(git.untracked, 'new file or folder, not tracked', 'new files or folders, not tracked') })
  }
  if (git.unpushed) {
    lines.push({ tone: 'unpushed', text: plural(git.unpushed, 'commit not pushed', 'commits not pushed') })
  }
  if (!lines.length) {
    lines.push({ tone: 'clean', text: entry.detached || !git.hasRemote ? 'Clean' : 'Clean, everything pushed' })
  }
  return lines
}

export function gitLines(entry: WorktreeEntry, activity?: WorktreeActivity, unreadable?: boolean): DetailLine[] {
  if (!canOpen(entry)) {
    return []
  }
  if (!activity) {
    return [{ text: unreadable ? 'Git state unavailable' : 'Checking Git…' }]
  }
  const { git } = activity
  if (!git) {
    return [{ text: 'Could not read the Git state' }]
  }
  const lines = describeGit(entry, git)
  if (unreadable) {
    // The last read of this repository failed, so these lines come from an earlier one.
    lines.push({ text: 'May be out of date: Git could not be read just now' })
  }
  return lines
}

/** A compact age for the row, such as "now", "5m", "3h" or "2d". */
export function shortAge(elapsed: number) {
  const unit = AGE_UNITS.find(({ ms }) => elapsed >= ms)
  return unit ? Math.floor(elapsed / unit.ms) + unit.short : 'now'
}

/** A spelled-out age for the tooltip and screen readers, such as "5 minutes ago". */
export function longAge(elapsed: number) {
  const unit = AGE_UNITS.find(({ ms }) => elapsed >= ms)
  return unit ? plural(Math.floor(elapsed / unit.ms), unit.one, unit.many) + ' ago' : 'just now'
}

export function ageTone(elapsed: number): AgeTone {
  if (elapsed < HOUR_MS) {
    return 'fresh'
  }
  return elapsed < DAY_MS ? 'recent' : 'old'
}

export function worktreeDetails(entry: WorktreeEntry, activity: WorktreeActivity | undefined, unreadable: boolean, now: number): WorktreeDetails {
  const changedAt = activity?.logsChangedAt
  const elapsed = changedAt == null ? null : Math.max(0, now - changedAt)
  return {
    heading: entry.detached && entry.head ? 'Detached at ' + entry.head.slice(0, 7) : gitWorktreeLabel(entry),
    status: worktreeStatus(entry),
    lines: gitLines(entry, activity, unreadable),
    logLine: !activity || !canOpen(entry) ? null : elapsed == null ? 'No log files yet' : 'Logs changed ' + longAge(elapsed),
    tone: activity?.git ? gitTone(activity.git) : 'unknown',
    elapsed,
  }
}
