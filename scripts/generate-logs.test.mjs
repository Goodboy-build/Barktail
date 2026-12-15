import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execPath } from 'node:process'
import test from 'node:test'
import { fileURLToPath, URL } from 'node:url'

const script = fileURLToPath(new URL('./generate-logs.mjs', import.meta.url))

test('generates numbered batches in a fresh directory on each run', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'barktail-burst-'))
  t.after(() => rmSync(cwd, {
    recursive: true,
    force: true
  }))

  const logs = join(cwd, 'tmp/logs')
  for (let run = 1; run <= 2; run++) {
    execFileSync(execPath, [script, '1001'], { cwd })
    assert.equal(readdirSync(logs).length, run)
  }

  for (const dir of readdirSync(logs)) {
    const data = readFileSync(join(logs, dir, 'requests.log'), 'utf8')
    const lines = data.trimEnd().split('\n')
    assert.equal(lines.length, 1001)
    assert.ok(data.endsWith('\n'))
    lines.forEach((line, index) => assert.equal(JSON.parse(line).request.id, index + 1))
  }
})
