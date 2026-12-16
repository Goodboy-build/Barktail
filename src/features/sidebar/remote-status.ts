import type { Repository } from '@/features/projects/project-types'

import { remoteHost } from '@/features/projects/remote-path'

export function remoteStatus(repository: Pick<Repository, 'commonDir' | 'sshUser' | 'unavailable'>, unreadable: boolean) {
  const destination = remoteHost(repository.commonDir)
  if (!destination) {
    return null
  }

  const host = repository.sshUser && !destination.includes('@') ? repository.sshUser + '@' + destination : destination
  if (repository.unavailable) {
    return {
      host,
      color: 'bg-(--error)',
      label: 'Repository unavailable',
      description: 'Barktail couldn’t list the worktrees over SSH. Refresh worktrees to retry.'
    }
  }

  if (unreadable) {
    return {
      host,
      color: 'bg-(--warning)',
      label: 'Activity unavailable',
      description: 'The last activity check failed. Git status and log times may be out of date.'
    }
  }

  return {
    host,
    color: 'bg-(--live)',
    label: 'Online',
    description: 'Barktail reached this repository over SSH on the last check.'
  }
}
