import { CommitParser } from 'conventional-commits-parser'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { stdout } from 'node:process'
import { URL } from 'node:url'
import { inc, prerelease, rcompare, valid } from 'semver'

const groups = [
  {
    type: 'breaking',
    title: 'Breaking changes',
    bump: 'major',
    entries: []
  },
  {
    type: 'feat',
    title: 'Features',
    bump: 'minor',
    entries: []
  },
  {
    type: 'fix',
    title: 'Fixes',
    bump: 'patch',
    entries: []
  },
  {
    type: 'perf',
    title: 'Performance',
    bump: 'patch',
    entries: []
  },
  {
    type: 'revert',
    title: 'Reverts',
    bump: 'patch',
    entries: []
  },
]

const parser = new CommitParser({ breakingHeaderPattern: /^(\w*)(?:\((.*)\))?!: (.*)$/ })

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' })
}

function planRelease() {
  const previousTag = git('tag', '--merged', 'HEAD', '--list', 'v*').trim().split('\n')
    .filter((tag) => {
      const version = valid(tag)
      return version && tag === `v${version}` && !prerelease(version)
    })
    .sort(rcompare)[0]

  const range = previousTag ? `${previousTag}..HEAD` : 'HEAD'
  const log = git('log', '--no-show-signature', '--format=%H%x00%B', '-z', range, '--').split('\0')

  for (let index = 0; index + 1 < log.length; index += 2) {
    const [sha, message] = [log[index], log[index + 1]]
    if (!message.trim()) {
      continue
    }

    const { type, scope, subject, notes } = parser.parse(message)
    if (!type || !subject) {
      continue
    }

    const group = groups.find((group) => group.type === (notes.length ? 'breaking' : type.toLowerCase()))
    if (!group) {
      continue
    }

    const summary = scope ? `**${scope}** ${subject}` : subject
    const details = notes.map((note) => note.text.trim())
      .filter((note) => note && note !== subject)
      .map((note) => '\n\n' + note.split('\n').map((line) => `  ${line}`).join('\n'))

    group.entries.push(`- ${summary} (${sha.slice(0, 7)})${details.join('')}`)
  }

  const populated = groups.filter((group) => group.entries.length)
  if (!populated.length) {
    return null
  }

  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'))
  const version = previousTag ? inc(previousTag, populated[0].bump) : config.version
  if (!version || valid(version) !== version || prerelease(version)) {
    throw new Error('Expected a stable release version.')
  }

  return {
    tag: `v${version}`,
    notes: populated.map(({ title, entries }) => `## ${title}\n\n${entries.join('\n')}`).join('\n\n'),
  }
}

stdout.write(JSON.stringify(planRelease()) + '\n')
