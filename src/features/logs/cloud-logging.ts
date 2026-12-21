import { type Node, type ParseError, parseTree } from 'jsonc-parser'

import type { CloudLogDetail, CloudLogPathSegment, CloudLogSummary, CloudLogValue } from '@/lib/bindings'

export type { CloudLogDetail, CloudLogSummary, CloudLogValue } from '@/lib/bindings'

const SUMMARY_PREVIEW_LENGTH = 160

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

export type SummaryFieldPath = CloudLogPathSegment[]

export interface LogSummaryFields {
  paths?: SummaryFieldPath[]
  disabled?: boolean
  onChange: (path: SummaryFieldPath, enabled: boolean) => void
}

export interface LogFieldValue {
  path: SummaryFieldPath
  json: string
}

export interface SummaryFieldPreview extends LogFieldValue {
  key: string
  label: string
  value: string
  copyText: string
  timestamp?: string
}

export interface CloudLogValueAction {
  path: SummaryFieldPath
  value: CloudLogValue
}

export function sameSummaryField(first: SummaryFieldPath, second: SummaryFieldPath) {
  return first.length === second.length && first.every((segment, index) => segment === second[index])
}

export function formatLogFieldPath(path: SummaryFieldPath) {
  return path.map((segment, index) => {
    if (typeof segment === 'number' || !/^[A-Za-z_$][\w$]*$/.test(segment)) {
      return `[${JSON.stringify(segment)}]`
    }

    return (index ? '.' : '') + segment
  }).join('')
}

export function findLogField(node: Node | undefined, path: SummaryFieldPath) {
  for (const segment of path) {
    if (!node?.children) {
      return undefined
    }

    const { children } = node
    if (typeof segment === 'number' && node.type === 'array') {
      node = children[segment]
    } else if (typeof segment === 'string' && node.type === 'object') {
      // The inspector keeps the last value when an object repeats a key.
      node = undefined
      for (let index = children.length - 1; index >= 0; index--) {
        const [key, value] = children[index].children ?? []
        if (key?.value === segment) {
          node = value
          break
        }
      }
    } else {
      return undefined
    }
  }

  return node
}

export function parseLogJson(source: string) {
  const errors: ParseError[] = []
  const root = parseTree(source, errors, { disallowComments: true })
  return errors.length ? undefined : root
}

export function previewSummaryFields(text: string, paths: SummaryFieldPath[]): SummaryFieldPreview[] {
  const source = text.trim()
  const root = parseLogJson(source)
  if (!root) {
    return []
  }

  return paths.flatMap((path) => {
    const node = path.length ? findLogField(root, path) : undefined
    if (!node) {
      return []
    }

    // Keep numbers as written while displaying strings without JSON quotes or escapes.
    const json = source.slice(node.offset, node.offset + node.length)
    const copyText = node.type === 'string' && typeof node.value === 'string' ? node.value : json

    // Back up one code unit when the preview limit falls inside a surrogate pair.
    const boundaryCodePoint = copyText.codePointAt(SUMMARY_PREVIEW_LENGTH - 1) ?? 0
    const previewLength = boundaryCodePoint > 0xffff ? SUMMARY_PREVIEW_LENGTH - 1 : SUMMARY_PREVIEW_LENGTH
    const preview = copyText.slice(0, previewLength).replace(/[\r\n\t]+/g, ' ')
    return [{
      key: JSON.stringify(path),
      path,
      json,
      label: formatLogFieldPath(path),
      value: preview + (copyText.length > previewLength ? '…' : ''),
      copyText
    }]
  })
}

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
