import assert from 'node:assert/strict'
import test from 'node:test'

import { checkReleaseStatus } from './check-release-status.mjs'

const repository = 'TriPSs/Barktail'
const sha = 'a'.repeat(40)

function checkFixture({
  tests = [
    {
      status: 'completed',
      conclusion: 'success'
    }],
  checks = [
    {
      name: 'Test on Ubuntu',
      status: 'completed',
      conclusion: 'success',
      check_suite: { id: 1 }
    },
    {
      name: 'Build on macOS',
      status: 'completed',
      conclusion: 'success',
      check_suite: { id: 1 }
    }
  ],
  status = {
    total_count: 0,
    state: 'pending'
  }
} = {}) {
  const repo = `repos/${repository}`
  const commit = `${repo}/commits/${sha}`
  const responses = {
    [`${repo}/actions/workflows/pull-requests.yml/runs?branch=main&event=push&head_sha=${sha}&per_page=1`]: {
      workflow_runs: tests
    },
    [`${repo}/actions/workflows/release.yml/runs?head_sha=${sha}&per_page=100`]: [
      { workflow_runs: [{ check_suite_id: 2 }] },
      { workflow_runs: [{ check_suite_id: 3 }] }
    ],
    [`${commit}/check-runs?filter=latest&per_page=100`]: [
      {
        check_runs: [
          {
            name: 'Publish macOS release',
            status: 'in_progress',
            conclusion: null,
            check_suite: { id: 2 }
          },
          {
            name: 'Publish macOS release',
            status: 'completed',
            conclusion: 'failure',
            check_suite: { id: 3 }
          }
        ]
      },
      { check_runs: checks }
    ],
    [`${commit}/status`]: status
  }

  checkReleaseStatus(repository, sha, (endpoint, flags) => {
    const response = responses[endpoint]
    assert.ok(response, `Unexpected request ${endpoint}`)
    if (Array.isArray(response)) {
      assert.deepEqual(flags, ['--paginate', '--slurp'])
    }

    return response
  })
}

test('allows green checks while ignoring pending or failed releases for the same commit', () => {
  assert.doesNotThrow(() => checkFixture())
})

test('requires a successful push test run on main', () => {
  assert.throws(() => checkFixture({ tests: [] }), /current state is missing/)
  assert.throws(() => checkFixture({
    tests: [
      {
        status: 'in_progress',
        conclusion: 'success'
      }]
  }), /in_progress/)

  assert.throws(() => checkFixture({
    tests: [
      {
        status: 'completed',
        conclusion: 'failure'
      }]
  }), /failure/)
})

test('blocks pending, failed, and skipped checks from other workflows', () => {
  for (const [status, conclusion] of [['queued', null], ['completed', 'failure'], ['completed', 'skipped']]) {
    assert.throws(() => checkFixture({
      checks: [
        {
          name: 'Code scanning',
          status,
          conclusion,
          check_suite: { id: 4 }
        }]
    }), /Code scanning/)
  }
})

test('requires green commit statuses when they are present', () => {
  assert.doesNotThrow(() => checkFixture({
    status: {
      total_count: 1,
      state: 'success'
    }
  }))

  assert.throws(() => checkFixture({
    status: {
      total_count: 1,
      state: 'pending'
    }
  }), /Combined commit status/)

  assert.throws(() => checkFixture({
    status: {
      total_count: 1,
      state: 'failure'
    }
  }), /Combined commit status/)
})
