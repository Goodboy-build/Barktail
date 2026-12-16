import { expect, test } from 'vitest'

import { createLogFileMatcher, includeSearchMatches, updateLogFileSearch } from '../log-file-search'
import { changeFileSelection } from '../log-file-selection'

const emptySearch = {
  query: '',
  files: null
}

test('new wildcard matches stay unchecked through edits until selected or the search is cleared', () => {
  const files = ['api-1.log', 'worker.log']
  const search = updateLogFileSearch(emptySearch, 'api', files, [], null)
  const incoming = [...files, 'api-2.log', 'api-3.log']
  const edited = updateLogFileSearch(search, 'api-*.log', incoming, [], null)
  const matches = incoming.filter(createLogFileMatcher(edited.query))
  expect(matches).toEqual(['api-1.log', 'api-2.log', 'api-3.log'])
  expect(matches.filter((file) => edited.files?.has(file))).toEqual(['api-1.log'])

  const single = includeSearchMatches(edited, {
    kind: 'toggleFile',
    name: 'api-2.log'
  })

  expect(single.files?.has('api-2.log')).toBe(true)
  expect(single.files?.has('api-3.log')).toBe(false)
  const all = includeSearchMatches(single, {
    kind: 'files',
    names: matches,
    enabled: true
  })

  expect(all.files).toEqual(new Set(incoming))
  expect(updateLogFileSearch(edited, ' ', incoming, [], null).files).toBeNull()

  const narrowed = changeFileSelection(null, {
    kind: 'toggleFile',
    name: 'api-1.log',
    searchFiles: single.files
  }, incoming, [])

  expect(narrowed).toEqual(['worker.log', 'api-2.log'])
})

test('search preserves selected paths across rotation and keeps hidden log history out of view', () => {
  const selected = ['api.log', 'previous.log']
  const search = updateLogFileSearch(emptySearch, '*.log', ['api.log'], [{
    source: 'hidden.log',
    position: {
      file: 'hidden',
      start: 0,
      end: 16,
      check: 0
    },
    id: 1,
    text: 'a retained line'
  }], selected)

  expect(search.files?.has('previous.log')).toBe(true)
  expect(changeFileSelection(selected, {
    kind: 'toggleFile',
    name: 'api.log',
    searchFiles: search.files
  }, ['api.log'], [])).toEqual(['previous.log'])
})

test.each(['apis-*', 'apis-*.', 'apis-*.l', 'apis-*.lo', 'apis-*.log'])('finds matching files as the user types %s', (search) => {
  const matchingFiles = ['apis-auth.log', 'apis-payments.log', 'services/apis-worker.log']
  const files = [...matchingFiles, 'frontend.log', 'backup-apis-auth.log']

  expect(files.filter(createLogFileMatcher(search))).toEqual(matchingFiles)
})

test('scopes partial wildcard searches to the requested directory', () => {
  const files = ['services/api/app.log', 'services/app.log', 'archive/api/app.log']

  expect(files.filter(createLogFileMatcher('services/*/app.lo'))).toEqual(['services/api/app.log'])
})

test('matches folder names with a wildcard', () => {
  const files = ['services/api.log', 'archive/services/worker.log', 'frontend/app.log']

  expect(files.filter(createLogFileMatcher('services*'))).toEqual(['services/api.log', 'archive/services/worker.log'])
})

test('finds log files by parts of their relative paths', () => {
  const files = ['api.log', 'services/api.log', 'services/worker.log']

  expect(files.filter(createLogFileMatcher('ices/api'))).toEqual(['services/api.log'])
})
