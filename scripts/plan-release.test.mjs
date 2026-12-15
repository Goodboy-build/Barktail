import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'
import test from 'node:test'
import { fileURLToPath, URL } from 'node:url'

const script = fileURLToPath(new URL('./plan-release.mjs', import.meta.url))

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'barktail-release-'))
  t.after(() => rmSync(cwd, {
    force: true,
    recursive: true
  }))

  function git(...args) {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8'
    })
  }

  git('init', '--quiet', '--initial-branch=main')
  git('config', 'user.name', 'Barktail test')
  git('config', 'user.email', 'barktail-test@example.org')
  git('config', 'commit.gpgsign', 'false')

  return {
    git,
    commit: (...paragraphs) => git('commit', '--quiet', '--allow-empty', ...paragraphs.flatMap((message) => ['-m', message])),
    plan: () => JSON.parse(execFileSync(execPath, [script], {
      cwd,
      encoding: 'utf8'
    })),
  }
}

test('plans the first release at the app version without changing branches or tags', (t) => {
  const { commit, git, plan } = fixture(t)
  const { version } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'))
  commit('docs: Write a guide')
  assert.equal(plan(), null)

  commit('feat(panes): Split log panes')
  const refs = git('show-ref', '--heads', '--tags')
  const release = plan()
  assert.equal(release.tag, `v${version}`)
  assert.match(release.notes, /## Features\n\n- \*\*panes\*\* Split log panes/)
  assert.doesNotMatch(release.notes, /Write a guide/)
  assert.equal(git('show-ref', '--heads', '--tags'), refs)
})

test('bumps stable tags from releasable commits and skips docs-only changes', (t) => {
  const { commit, git, plan } = fixture(t)
  commit('feat: Add log viewer')
  git('tag', 'v0.9.9')
  git('tag', 'v10.0.0-beta.1')
  git('tag', 'vnull')
  commit('docs: Update usage')
  assert.equal(plan(), null)

  commit('fix: Restore log filters')
  assert.equal(plan().tag, 'v0.9.10')
  assert.doesNotMatch(plan().notes, /Add log viewer/)

  commit('feat: Add panes')
  assert.equal(plan().tag, 'v0.10.0')

  commit('feat(config)!: Move the workspace config')
  assert.equal(plan().tag, 'v1.0.0')
  assert.match(plan().notes, /^## Breaking changes/)
})

test('includes BREAKING CHANGE footer details in release notes', (t) => {
  const { commit, git, plan } = fixture(t)
  commit('feat: Support project settings')
  git('tag', 'v1.4.0')
  commit('refactor: Move the log settings', 'BREAKING CHANGE: Set the new log path.')

  const release = plan()
  assert.equal(release.tag, 'v2.0.0')
  assert.match(release.notes, /## Breaking changes[\s\S]*Set the new log path/)
})
