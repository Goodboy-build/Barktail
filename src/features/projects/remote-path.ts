const sshPath = /^ssh:\/\/((?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}@)?[A-Za-z0-9_][A-Za-z0-9_.-]{0,254})(?=\/)/

export function remoteHost(path: string): string | null {
  // The host and path are stored literally to preserve SSH aliases and Git paths.
  return sshPath.exec(path)?.[1] ?? null
}

export function remotePathDetails(path: string, sshUser: string | null = null) {
  const match = sshPath.exec(path)
  if (!match) {
    return null
  }

  const [prefix, destination] = match
  const host = sshUser && !destination.includes('@') ? sshUser + '@' + destination : destination
  return {
    host,
    path: path.slice(prefix.length)
  }
}

export function projectLocationLabel(name: string, host: string | null) {
  return host ? name + ' on ' + host : name
}

export function worktreePaneLabel(root: string, name: string | undefined, sshUser?: string | null) {
  const remote = remotePathDetails(root, sshUser)
  return remote ? 'SSH ' + remote.host + ' · ' + (name ?? remote.path) : name ?? root
}
