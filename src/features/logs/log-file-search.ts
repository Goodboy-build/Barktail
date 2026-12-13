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

  // Allow the filename to continue past the text typed so far.
  const pattern = (search + '*').split('/').map((segment) => segment.split(/\*+/))
  if (pattern.length === 1) {
    return (file) => matchesPathSegment(file.slice(file.lastIndexOf('/') + 1).toLowerCase(), pattern[0])
  }
  return (file) => {
    const segments = file.toLowerCase().split('/')
    return segments.length === pattern.length
      && pattern.every((parts, index) => matchesPathSegment(segments[index], parts))
  }
}
