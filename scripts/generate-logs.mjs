import { mkdir, mkdtemp, open } from 'node:fs/promises'
import { join } from 'node:path'
import { argv, stdout } from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

const count = Number(argv[2] ?? 100_000)
if (!Number.isSafeInteger(count) || count < 1) {
  throw new Error('Supply a positive integer line count')
}

await mkdir('tmp/logs', { recursive: true })
const directory = await mkdtemp('tmp/logs/burst-')
const file = await open(join(directory, 'requests.log'), 'wx')
try {
  stdout.write('Writing ' + count + ' synthetic entries under ' + directory + '\n')
  for (let first = 1; first <= count; first += 1000) {
    const rows = []
    const end = Math.min(first + 999, count)
    for (let id = first; id <= end; id++) {
      rows.push(JSON.stringify({
        severity: id % 100 === 0 ? 'WARNING' : 'INFO',
        message: 'Request ' + id + ' of ' + count,
        request: {
          id,
          path: '/checkout'
        }
      }))
    }

    await file.writeFile(rows.join('\n') + '\n')
    await sleep(10)
  }
} finally {
  await file.close()
}
