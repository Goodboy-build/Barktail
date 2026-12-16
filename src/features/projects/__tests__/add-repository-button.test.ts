import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

import { AddRepositoryButtons, AddRepositorySplitButton } from '../add-repository-button'

test('only the SSH action advertises a dialog when adding a repository', () => {
  const props = {
    busy: false,
    onAdd: vi.fn(),
    onAddRemote: vi.fn()
  }

  const sidebar = renderToStaticMarkup(createElement(AddRepositorySplitButton, props))
  expect(sidebar).toContain('Add repository…')
  expect(sidebar).not.toContain('aria-haspopup="dialog"')

  const buttons = renderToStaticMarkup(createElement(AddRepositoryButtons, props)).match(/<button\b.*?<\/button>/g)
  expect(buttons?.[0]).not.toContain('aria-haspopup')
  expect(buttons?.[1]).toContain('aria-haspopup="dialog"')
})
