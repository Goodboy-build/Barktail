import { execFileSync } from 'node:child_process'
import { env, stdout } from 'node:process'

function readGitHub(endpoint, flags = []) {
  return JSON.parse(execFileSync('gh', ['api', endpoint, ...flags], { encoding: 'utf8' }))
}

export function checkReleaseStatus(repository, sha, read = readGitHub) {
  if (!repository || !sha) {
    throw new Error('GITHUB_REPOSITORY and GITHUB_SHA are required to check release status.')
  }

  const repo = `repos/${repository}`
  const commit = `${repo}/commits/${sha}`
  const { workflow_runs: [tests] } = read(
    `${repo}/actions/workflows/pull-requests.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`,
  )

  const testResult = tests?.status === 'completed' ? tests.conclusion : tests?.status
  if (testResult !== 'success') {
    throw new Error(`Tests on main must pass before publishing ${sha} (current state is ${testResult ?? 'missing'}).`)
  }

  const paginate = ['--paginate', '--slurp']
  const releasePages = read(`${repo}/actions/workflows/release.yml/runs?head_sha=${sha}&per_page=100`, paginate)
  // Release jobs appear as checks while they are waiting for approval or running.
  const releaseSuites = new Set(releasePages.flatMap((page) => page.workflow_runs.map((run) => run.check_suite_id)))
  const checkPages = read(`${commit}/check-runs?filter=latest&per_page=100`, paginate)
  const blocked = checkPages.flatMap((page) => page.check_runs)
    .filter(({ check_suite: suite }) => !suite || !releaseSuites.has(suite.id))
    .map(({ name, status, conclusion }) => ({
      name,
      result: status === 'completed' ? conclusion : status
    }))
    .filter(({ result }) => result !== 'success')
    .map(({ name, result }) => `${name} (${result})`)

  if (blocked.length > 0) {
    throw new Error(`Checks must pass before publishing ${sha}. ${blocked.join(', ')}.`)
  }

  const { state, total_count: totalCount } = read(`${commit}/status`)
  if (totalCount > 0 && state !== 'success') {
    throw new Error(`Combined commit status for ${sha} is ${state}.`)
  }
}

if (import.meta.main) {
  checkReleaseStatus(env.GITHUB_REPOSITORY, env.GITHUB_SHA)
  stdout.write(`All checks passed for ${env.GITHUB_SHA}.\n`)
}
