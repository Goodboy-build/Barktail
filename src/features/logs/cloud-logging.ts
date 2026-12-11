export type CloudLogSummary = {
  message: string
  severity?: 'DEFAULT' | 'DEBUG' | 'INFO' | 'NOTICE' | 'WARNING' | 'ERROR' | 'CRITICAL' | 'ALERT' | 'EMERGENCY'
  timestamp?: string
}

export type CloudLogDetail = {
  message: string
  timestamp: string | null
  logName: string | null
  resource: string | null
  trace: string | null
  json: string
}

export type CloudLogInspection =
  | { detail: CloudLogDetail }
  | { error: string }

export function severityClass(severity: CloudLogSummary['severity']) {
  switch (severity) {
    case 'DEBUG':
      return 'level-debug'
    case 'INFO':
    case 'NOTICE':
      return 'level-info'
    case 'WARNING':
      return 'level-warning'
    case 'ERROR':
    case 'CRITICAL':
    case 'ALERT':
    case 'EMERGENCY':
      return 'level-error'
    default:
      return 'text-muted-foreground'
  }
}
