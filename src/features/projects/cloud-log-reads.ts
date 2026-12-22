import { invoke } from '@tauri-apps/api/core'

import type { CachedCloudLogCursor, CachedCloudLogPage, CloudLogCursor, CloudLogInterval, CloudLogPage, CloudLogRange, CloudLogTimeline } from '@/lib/bindings'

type CloudLogTarget = {
  projectId: string
  viewName: string | null
  range: CloudLogRange
}

export type CloudLogPageTarget = CloudLogTarget & { interval?: CloudLogInterval | null }

export type CloudLogPageRequest<Cursor> = CloudLogPageTarget & (
  | { before?: Cursor | null, after?: never }
  | { before?: never, after?: Cursor | null }
)

type CloudTimelineRequest = CloudLogTarget & { cached: boolean }

export function readCloudProject(args: CloudLogPageRequest<CloudLogCursor>) {
  return invoke<CloudLogPage>('read_cloud_project', args)
}

export function readCachedCloudLogs(args: CloudLogPageRequest<CachedCloudLogCursor>) {
  return invoke<CachedCloudLogPage>('read_cached_cloud_logs', args)
}

export function readCloudTimeline(args: CloudTimelineRequest & { cached: false }): Promise<CloudLogTimeline>
export function readCloudTimeline(args: CloudTimelineRequest): Promise<CloudLogTimeline | null>
export function readCloudTimeline(args: CloudTimelineRequest) {
  return invoke<CloudLogTimeline | null>('read_cloud_timeline', args)
}
