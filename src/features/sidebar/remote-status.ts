import type { Repository } from '@/features/projects/project-types'

import { remotePathDetails } from '@/features/projects/remote-path'

export function remoteStatus(repository: Pick<Repository, 'commonDir' | 'sshUser' | 'unavailable' | 'restoring' | 'activityError'>, unreadable: boolean) {
  const location = remotePathDetails(repository.commonDir, repository.sshUser)
  if (!location) {
    return null
  }

  const { host } = location
  if (repository.restoring) {
    return {
      host,
      color: 'bg-muted-foreground',
      label: 'Connecting',
      description: 'Barktail is fetching the saved worktrees over SSH.'
    }
  }

  if (repository.unavailable) {
    return {
      host,
      color: 'bg-(--error)',
      label: 'Repository unavailable',
      description: repository.unavailable
    }
  }

  if (repository.activityError || unreadable) {
    return {
      host,
      color: 'bg-(--warning)',
      label: 'Activity unavailable',
      description: repository.activityError ?? 'The last activity check failed. Git status and log times may be out of date.'
    }
  }

  return {
    host,
    color: 'bg-(--live)',
    label: 'Online',
    description: 'Barktail reached this repository over SSH on the last check.'
  }
}
