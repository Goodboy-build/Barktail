import type { FileAction, LogLine } from './log-types'

// A file may have rotated out of the directory while its lines are still visible.
export function knownLogFiles(files: string[], lines: LogLine[]) {
  const known = new Set(files)
  for (const { source } of lines) {
    known.add(source)
  }

  return known
}

export function changeFileSelection(
  selection: string[] | null,
  action: FileAction,
  files: string[],
  lines: LogLine[]
) {
  // Narrow the current selection without checking files that arrived during a search.
  const current = selection ?? action.searchFiles
  const selected = current ? new Set(current) : knownLogFiles(files, lines)
  const names = action.kind === 'files' ? action.names : [action.name]
  const enabled = action.kind === 'files' ? action.enabled : !selected.has(action.name)
  for (const name of names) {
    if (enabled) {
      selected.add(name)
    } else {
      selected.delete(name)
    }
  }

  return enabled && files.every((file) => selected.has(file)) ? null : [...selected]
}
