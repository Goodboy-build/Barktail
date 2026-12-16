const sshPath = /^ssh:\/\/((?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}@)?[A-Za-z0-9_][A-Za-z0-9_.-]{0,254})\//

export function remoteHost(path: string): string | null {
  // The host and path are stored literally to preserve SSH aliases and Git paths.
  return sshPath.exec(path)?.[1] ?? null
}
