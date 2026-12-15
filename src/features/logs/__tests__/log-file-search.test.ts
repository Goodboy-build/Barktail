import { expect, test } from 'vitest'

import { createLogFileMatcher } from '../log-file-search'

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
