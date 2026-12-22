import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import type { CloudLogValueAction } from '../cloud-logging'

import { createDropdownMenuHandle } from '@/components/ui/dropdown-menu'

import { CloudLogTree } from '../cloud-log-tree'

test('renders a stack trace with line breaks and indentation while preserving literal escapes', () => {
  const html = renderToStaticMarkup(createElement(CloudLogTree, {
    value: {
      kind: 'object',
      value: [['stack_trace', {
        kind: 'string',
        value: 'TypeError: unexpected value\r\n    at fetch (api.ts:28:27)\n\n\tat map (app.ts:42:11)\r    at run (C:\\new\\trace.ts)'
      }]]
    },
    expansion: {
      expandAll: false,
      toggledFields: new Set<string>()
    },
    menu: createDropdownMenuHandle<CloudLogValueAction>(),
    onChangeFields: vi.fn(),
    actions: null
  }))

  expect(html).toContain('&quot;TypeError: unexpected value\n    at fetch (api.ts:28:27)\n\n\tat map (app.ts:42:11)\n    at run (C:\\\\new\\\\trace.ts)&quot;')
})
