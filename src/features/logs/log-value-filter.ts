import type { LogFieldValue } from './cloud-logging'
import type { LogEntry } from './log-types'
import type { Node } from 'jsonc-parser'

import { findLogField, parseLogJson } from './cloud-logging'

export interface LogValueFilter extends LogFieldValue {
  mode: 'show' | 'hide'
}

function numberKey(raw: string) {
  // Compare decimal values without rounding large integers or exponents.
  const [decimal, exponent = '0'] = raw.toLowerCase().split('e')
  const negative = decimal.startsWith('-')
  const [integer, fraction = ''] = (negative ? decimal.slice(1) : decimal).split('.')
  const digits = (integer + fraction).replace(/^0+/, '')
  if (!digits) {
    return '0'
  }

  // Start each match at a nonzero digit to avoid rescanning long runs of zeros.
  const significant = digits.replace(/([1-9])0+$/, '$1')
  const power = BigInt(exponent) + BigInt(digits.length - significant.length - fraction.length)
  return `${negative ? '-' : ''}${significant}e${power}`
}

function valueKey(node: Node, source: string): string {
  switch (node.type) {
    case 'object': {
      const fields = new Map<string, Node>()
      for (const property of node.children ?? []) {
        const [key, value] = property.children ?? []
        if (key && value) {
          fields.set(JSON.stringify(key.value), value)
        }
      }

      const keys = [...fields.keys()].sort()
      return '{' + keys.map((key) => key + ':' + valueKey(fields.get(key)!, source)).join(',') + '}'
    }

    case 'array':
      return '[' + (node.children ?? []).map((value) => valueKey(value, source)).join(',') + ']'
    case 'number':
      return numberKey(source.slice(node.offset, node.offset + node.length))
    default:
      return JSON.stringify(node.value)
  }
}

export function createLogValueMatcher({ mode, path, json }: LogValueFilter) {
  const value = parseLogJson(json)
  const expected = value && valueKey(value, json)
  const visibility = new WeakMap<LogEntry, boolean>()

  return (line: LogEntry) => {
    const cached = visibility.get(line)
    if (cached !== undefined) {
      return cached
    }

    const source = line.text.trim()
    let matches = false
    try {
      const field = source.startsWith('{') ? findLogField(parseLogJson(source), path) : undefined
      matches = field !== undefined && valueKey(field, source) === expected
    } catch (error) {
      // Parsing or comparing deeply nested JSON can exceed the call stack.
      if (!(error instanceof RangeError)) {
        throw error
      }
    }

    const visible = mode === 'show' ? matches : !matches
    visibility.set(line, visible)
    return visible
  }
}
