import { Tooltip } from '@base-ui/react/tooltip'
import { CircleDot, GitBranch, Pin } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { SplitLayout } from '@/features/logs/log-types'
import { cn } from '@/lib/utils'
import {
  canOpen,
  gitWorktreeLabel,
  type GitState,
  type WorktreeActivity,
  type WorktreeEntry,
  type WorktreePreferences
} from './project-types'
import { DAY, HOUR, MINUTE } from './use-worktree-activity'
import { WorktreeActions } from './worktree-actions'

const stateColors = {
  changes: 'text-(--git-changes)',
  staged: 'text-(--git-staged)',
  unpushed: 'text-(--git-unpushed)',
  clean: 'text-muted-foreground',
}

const dotColors = {
  changes: 'bg-(--git-changes)',
  staged: 'bg-(--git-staged)',
  unpushed: 'bg-(--git-unpushed)',
  clean: 'bg-muted-foreground',
}

type GitTone = keyof typeof stateColors

interface DetailLine {
  tone?: GitTone
  text: string
}

function plural(count: number, one: string, many: string) {
  return count + ' ' + (count === 1 ? one : many)
}

function folderName(root: string) {
  return root.split(/[\\/]/).filter(Boolean).pop() ?? root
}

/** The row title: a custom name, else the branch without its type prefix, else the folder. */
function worktreeTitle(entry: WorktreeEntry, preferences?: WorktreePreferences) {
  if (preferences?.name) {
    return preferences.name
  }
  if (entry.detached || !entry.branch) {
    return folderName(entry.root)
  }
  return entry.branch.slice(entry.branch.indexOf('/') + 1) || entry.branch
}

function heading(entry: WorktreeEntry) {
  if (entry.detached && entry.head) {
    return 'Detached at ' + entry.head.slice(0, 7)
  }
  return gitWorktreeLabel(entry)
}

function worktreeStatus(entry: WorktreeEntry) {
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

function gitTone(git: GitState): GitTone {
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

function gitLines(entry: WorktreeEntry, activity?: WorktreeActivity, unreadable?: boolean): DetailLine[] {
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
    lines.push({ tone: 'changes', text: plural(git.untracked, 'new file, not tracked', 'new files, not tracked') })
  }
  if (git.unpushed) {
    lines.push({ tone: 'unpushed', text: plural(git.unpushed, 'commit not pushed', 'commits not pushed') })
  }
  if (!lines.length) {
    lines.push({ tone: 'clean', text: entry.detached ? 'Clean' : 'Clean, everything pushed' })
  }
  return lines
}

function shortAge(elapsed: number) {
  if (elapsed < MINUTE) {
    return 'now'
  }
  if (elapsed < HOUR) {
    return Math.floor(elapsed / MINUTE) + 'm'
  }
  if (elapsed < DAY) {
    return Math.floor(elapsed / HOUR) + 'h'
  }
  return Math.floor(elapsed / DAY) + 'd'
}

function longAge(elapsed: number) {
  if (elapsed < MINUTE) {
    return 'just now'
  }
  if (elapsed < HOUR) {
    return plural(Math.floor(elapsed / MINUTE), 'minute', 'minutes') + ' ago'
  }
  if (elapsed < DAY) {
    return plural(Math.floor(elapsed / HOUR), 'hour', 'hours') + ' ago'
  }
  return plural(Math.floor(elapsed / DAY), 'day', 'days') + ' ago'
}

function ageColor(elapsed: number) {
  if (elapsed < HOUR) {
    return 'font-bold text-foreground'
  }
  if (elapsed < DAY) {
    return 'text-(--age-recent)'
  }
  return 'text-muted-foreground'
}

interface WorktreeRowProps {
  entry: WorktreeEntry
  preferences?: WorktreePreferences
  activity?: WorktreeActivity
  /** The repository's Git state couldn't be read, so a missing state won't arrive. */
  unreadable?: boolean
  now: number
  selected: boolean
  disabled: boolean
  onSelect: () => void
  onRename: () => void
  onPin: (pinned: boolean) => void
  onSplit: (layout: SplitLayout) => void
  onSettings: () => void
}

export function WorktreeRow({
  entry,
  preferences,
  activity,
  unreadable,
  now,
  selected,
  disabled,
  onSelect,
  onRename,
  onPin,
  onSplit,
  onSettings
}: WorktreeRowProps) {
  const pinned = preferences?.pinned ?? false
  const Icon = pinned ? Pin : entry.detached ? CircleDot : GitBranch
  const title = worktreeTitle(entry, preferences)
  const status = worktreeStatus(entry)
  const lines = gitLines(entry, activity, unreadable)
  const tone = activity?.git ? gitTone(activity.git) : 'clean'
  const changedAt = activity?.logsChangedAt
  const elapsed = changedAt == null ? null : Math.max(0, now - changedAt)
  const logLine = !activity || !canOpen(entry) ? null
    : elapsed == null ? 'No log files yet' : 'Logs changed ' + longAge(elapsed)
  const summary = [pinned && 'Pinned', status, ...lines.map((line) => line.text), logLine].filter(Boolean).join(', ')

  return (
    <li
      className='group/worktree relative rounded-md hover:bg-accent data-selected:bg-accent'
      data-selected={selected ? '' : undefined}
    >
      <Tooltip.Root>
        <Tooltip.Trigger
          render={<Button
            variant='ghost'
            disabled={disabled || !canOpen(entry)}
            focusableWhenDisabled
          />}
          aria-current={selected ? 'true' : undefined}
          className='h-8 w-full justify-start gap-2 px-2 text-left [&_svg]:size-3.5 aria-[current=true]:text-primary aria-disabled:opacity-50'
          onClick={onSelect}
        >
          <Icon
            aria-hidden='true'
            className={stateColors[tone]}
          />
          <span
            className='min-w-0 flex-1 truncate'
            dir='auto'
          >{title}</span>
          <span className='sr-only'>{', ' + summary}</span>
          {elapsed != null && (
            <span
              aria-hidden='true'
              className={cn('w-7 shrink-0 text-right text-[11px] font-normal tabular-nums', ageColor(elapsed))}
            >
              {shortAge(elapsed)}
            </span>
          )}
        </Tooltip.Trigger>
        <Tooltip.Portal>
          <Tooltip.Positioner
            side='right'
            align='start'
            sideOffset={8}
            className='z-30'
          >
            <Tooltip.Popup
              className='popover-surface grid w-64 gap-0.5 rounded-lg border border-border bg-card px-3 py-2.5 text-xs/[18px] shadow-xl shadow-black/60'
            >
              <div
                className='mb-1 font-semibold [overflow-wrap:anywhere]'
                dir='auto'
              >{heading(entry)}</div>
              {status && <div className='text-muted-foreground'>{status}</div>}
              {lines.map((line) => (
                <div
                  key={line.text}
                  className='flex items-center gap-2'
                >
                  <span className={cn('size-2 shrink-0 rounded-full', line.tone ? dotColors[line.tone] : 'invisible')} />
                  <span>{line.text}</span>
                </div>
              ))}
              {logLine && <div className='pl-4 text-muted-foreground'>{logLine}</div>}
            </Tooltip.Popup>
          </Tooltip.Positioner>
        </Tooltip.Portal>
      </Tooltip.Root>
      <WorktreeActions
        label={title}
        pinned={pinned}
        disabled={disabled}
        onRename={onRename}
        onPin={() => onPin(!pinned)}
        onSplit={canOpen(entry) ? onSplit : undefined}
        onSettings={onSettings}
      />
    </li>
  )
}
