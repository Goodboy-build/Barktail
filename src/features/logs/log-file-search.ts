import type { FileAction, LogLine, ViewerSettings } from './log-types'

import { knownLogFiles } from './log-file-selection'

export interface LogFileSearch {
  query: string
  files: ReadonlySet<string> | null
}

export function activeLogFiles(viewer: Pick<ViewerSettings, 'selectedFiles' | 'disabledFiles'>, filter: LogFileSearch) {
  // Legacy selections need the first list of paths before any content is read.
  if (viewer.disabledFiles.length) {
    return new Set<string>()
  }

  const files = viewer.selectedFiles ?? filter.files
  if (!files) {
    return null
  }

  const search = filter.query.trim().toLowerCase()
  return new Set(search ? [...files].filter(createLogFileMatcher(search)) : files)
}

export function updateLogFileSearch(
  previous: LogFileSearch,
  query: string,
  files: string[],
  lines: LogLine[],
  selected: string[] | null
): LogFileSearch {
  // Keep the original paths as the query is edited, even across rotations.
  let paths = previous.files
  if (!query.trim()) {
    paths = null
  } else if (!paths) {
    paths = knownLogFiles(selected ? files.concat(selected) : files, lines)
  }

  return {
    query,
    files: paths
  }
}

export function includeSearchMatches(search: LogFileSearch, action: FileAction) {
  const { files } = search
  if (!files || (action.kind === 'files' && !action.enabled)) {
    return search
  }

  const names = action.kind === 'files' ? action.names : [action.name]
  if (names.every((name) => files.has(name))) {
    return search
  }

  return {
    ...search,
    files: new Set([...files, ...names])
  }
}

function matchesPathSegment(segment: string, parts: string[]) {
  const prefix = parts[0]
  if (parts.length === 1) {
    return segment === prefix
  }

  const suffix = parts[parts.length - 1]
  if (!segment.startsWith(prefix) || !segment.endsWith(suffix)) {
    return false
  }

  let offset = prefix.length
  for (let index = 1; index < parts.length - 1; index += 1) {
    const part = parts[index]
    const matchIndex = segment.indexOf(part, offset)
    if (matchIndex === -1) {
      return false
    }

    offset = matchIndex + part.length
  }

  return offset <= segment.length - suffix.length
}

export function createLogFileMatcher(search: string): (file: string) => boolean {
  if (!search) {
    return () => true
  }

  if (!search.includes('*')) {
    return (file) => file.toLowerCase().includes(search)
  }

  // Allow the last path segment to continue past the text typed so far.
  const pattern = (search + '*').split('/').map((segment) => segment.split(/\*+/))
  return (file) => {
    const segments = file.toLowerCase().split('/')
    if (pattern.length === 1) {
      return segments.some((segment) => matchesPathSegment(segment, pattern[0]))
    }

    return segments.length === pattern.length
      && pattern.every((parts, index) => matchesPathSegment(segments[index], parts))
  }
}
