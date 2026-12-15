import type { WorktreeActivity } from '@/lib/bindings'

export type { GitState, WorktreeActivity } from '@/lib/bindings'

export type Placement = {
  recent: ReadonlyMap<string, number>
  clean: ReadonlySet<string>
}

export type ActivityByRoot = Partial<Record<string, WorktreeActivity>>
