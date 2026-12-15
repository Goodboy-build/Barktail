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
  json: CloudLogValue
}

export type CloudLogValue =
  | { kind: 'null' }
  | { kind: 'boolean'
    value: boolean }
  | { kind: 'number' | 'string'
    value: string }
  | { kind: 'array'
    value: CloudLogValue[] }
  | { kind: 'object'
    value: [string, CloudLogValue][] }

export type CloudLogInspection =
  | { detail: CloudLogDetail }
  | { error: string }

export type CloudLogDetailsState = {
  inspection?: CloudLogInspection
  expandAll: boolean
  toggledFields: ReadonlySet<string>
}

export type CloudLogFieldChange = { kind: 'expandAll' | 'collapseAll' } | { kind: 'toggleField'
  path: string }

export function formatCloudLogValue(value: CloudLogValue): string {
  switch (value.kind) {
    case 'object':
      return '{' + value.value.map(([key, child]) => JSON.stringify(key) + ': ' + formatCloudLogValue(child)).join(', ') + '}'
    case 'array':
      return '[' + value.value.map(formatCloudLogValue).join(', ') + ']'
    case 'string':
      return JSON.stringify(value.value)
    case 'boolean':
      return String(value.value)
    case 'number':
      return value.value
    case 'null':
      return 'null'
  }
}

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
