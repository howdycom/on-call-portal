import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { repositoryOf, verifyReleaseCI } from './check-release-ci.mjs'
import { compare } from './check-test-mocks.mjs'

const repository = 'acme/on-call-portal'
const sha = 'a'.repeat(40)
const otherSha = 'b'.repeat(40)
const trustedRun = {
  id: 17,
  run_number: 17,
  run_attempt: 2,
  head_sha: sha,
  event: 'push',
  head_branch: 'main',
  head_repository: { full_name: repository },
  path: '.github/workflows/ci.yml',
  status: 'completed',
  conclusion: 'success',
}
const passedGate = { name: 'Unit coverage gate', head_sha: sha, status: 'completed', conclusion: 'success' }

function api({ main = sha, runs = [trustedRun], jobs = [passedGate] } = {}) {
  return (path) => {
    if (path === 'git/ref/heads/main') return { object: { sha: main } }
    if (path === `actions/workflows/ci.yml/runs?head_sha=${sha}&branch=main&event=push&per_page=100`) {
      return { workflow_runs: runs }
    }
    assert.equal(path, 'actions/runs/17/attempts/2/jobs')
    return { jobs }
  }
}

test('release accepts the successful gate for the intended SHA and latest attempt', () => {
  assert.doesNotThrow(() => verifyReleaseCI(sha, repository, api()))
})

test('release rejects absent, wrong-SHA, untrusted, stale, or failed CI', () => {
  for (const state of [
    { runs: [] },
    { runs: [{ ...trustedRun, head_sha: otherSha }] },
    { runs: [{ ...trustedRun, event: 'pull_request' }] },
    { runs: [{ ...trustedRun, head_repository: { full_name: 'fork/on-call-portal' } }] },
    { runs: [trustedRun, { ...trustedRun, run_number: 18, conclusion: 'failure' }] },
    { main: otherSha },
  ]) {
    assert.throws(() => verifyReleaseCI(sha, repository, api(state)), /main/)
  }
})

test('an old workflow run or incomplete gate cannot authorize release', () => {
  for (const jobs of [[], [{ ...passedGate, head_sha: otherSha }], [{ ...passedGate, conclusion: 'skipped' }]]) {
    assert.throws(() => verifyReleaseCI(sha, repository, api({ jobs })), /no successful Unit coverage gate/)
  }
})

test('the repository comes from the origin, and only from GitHub', () => {
  for (const address of [
    'git@github.com:acme/on-call-portal.git\n',
    'https://github.com/acme/on-call-portal',
    'https://github.com/acme/on-call-portal.git',
    'ssh://git@github.com/acme/on-call-portal.git',
  ]) {
    assert.equal(repositoryOf(address), repository)
  }
  for (const address of ['', 'https://github.com.example.com/acme/on-call-portal', 'git@gitlab.com:acme/on-call-portal.git', '/tmp/on-call-portal']) {
    assert.throws(() => repositoryOf(address), /not a GitHub repository/)
  }
})

test('aggregate check fails closed on failed, missing, skipped, and canceled jobs', () => {
  for (const result of ['success', 'failure', '', 'skipped', 'cancelled']) {
    const child = spawnSync('sh', ['.github/scripts/require-job-success.sh', result], { encoding: 'utf8' })
    assert.equal(child.status, result === 'success' ? 0 : 1, child.stderr)
  }
})

test('test-double inventory must match the tests and can only shrink against the base', () => {
  const legacy = 'test/old.test.ts\tmock old'
  const added = 'test/new.test.ts\tmock new'
  assert.deepEqual(compare([], [], [legacy]), { untracked: [], stale: [], growth: [] })
  assert.deepEqual(compare([legacy, added], [legacy], [legacy]).untracked, [added])
  assert.deepEqual(compare([legacy, added], [legacy, added], [legacy]).growth, ['mock new'])
})
