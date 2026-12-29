import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import {
  artifactJson,
  firstZipFile,
  graphql,
  readableReason,
  resultOf,
  runFailure,
  runToRelease,
  workflowRuns,
} from '../src/lib/sources/github-client.ts'
import { ago, run } from './support/fixtures.ts'
import { answerRoutes, answerWeb, zipAnswer, zipOf } from './support/web.ts'

vi.mock('../src/lib/tokens.ts', () => ({ githubToken: async () => 'token' }))

test('a question to GitHub fails when its answer has an error or is empty', async () => {
  answerWeb(() => Response.json({ data: { viewer: 1 } }))
  assert.deepEqual(await graphql('query', {}), { viewer: 1 })
  answerWeb(() => Response.json({ data: { viewer: 1 }, errors: [{ message: 'Something is missing' }] }))
  await assert.rejects(graphql('query', {}), /GitHub: Something is missing/)
  answerWeb(() => Response.json({}))
  await assert.rejects(graphql('query', {}), /GitHub: empty answer/)
})

test('a run is a release, with no end while it goes on', () => {
  assert.deepEqual(
    [
      { status: 'in_progress', conclusion: null },
      { status: 'completed', conclusion: 'success' },
      { status: 'completed', conclusion: 'cancelled' },
      { status: 'completed', conclusion: 'skipped' },
      { status: 'completed', conclusion: 'timed_out' },
    ].map(resultOf),
    ['running', 'success', 'cancelled', 'cancelled', 'failure'],
  )
  const done = runToRelease(run({ id: 5 }), 'v1')
  assert.deepEqual([done.id, done.label, done.finishedAt, done.by], ['5', 'v1', ago(2), 'ana'])
  const going = runToRelease(run({ status: 'queued', actor: null }), 'v2')
  assert.deepEqual([going.finishedAt, going.by, going.result], [null, null, 'running'])
})

test('a list of runs from days ago does not take the portal back, and it is noted', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const older = run({ created_at: ago(50) })
  const newer = run({ created_at: ago(1) })
  let answer = [newer, older]
  answerRoutes({ 'deploy.yml': () => ({ workflow_runs: answer }) })
  const read = async () => (await workflowRuns({ repo: 'org/repo', file: 'deploy.yml', limit: 2 })).map(({ id }) => id)
  assert.deepEqual(await read(), [newer.id, older.id])
  assert.equal(warn.mock.calls.length, 0)
  answer = [older]
  assert.deepEqual(await read(), [newer.id, older.id])
  assert.match(String(warn.mock.calls[0]?.[0]), /GitHub answered with an old list/)
})

test('the record of a run is read from its zip, once', async () => {
  assert.equal(firstZipFile(zipOf('plain', false)), 'plain')
  assert.equal(firstZipFile(zipOf('squeezed')), 'squeezed')
  assert.throws(() => firstZipFile(Buffer.from('hello')), /Not a zip file/)
  const web = answerRoutes({ 'artifacts/77/zip': zipAnswer({ sha: 'abc' }) })
  assert.deepEqual(await artifactJson('org/repo', 77), { sha: 'abc' })
  assert.deepEqual(await artifactJson('org/repo', 77), { sha: 'abc' })
  assert.equal(web.mock.calls.length, 1)
})

test('a reason fits in one line and leaves out what says nothing', () => {
  assert.equal(readableReason(['', 'Process completed with exit code 1.', 'The `build`\n  broke']), 'The build broke.')
  assert.equal(readableReason(['The operation was canceled.']), null)
  assert.equal(readableReason(['Is it down?']), 'Is it down?')
  const long = readableReason([`${'word '.repeat(60)}`]) ?? ''
  assert.ok(long.length <= 221 && long.endsWith('word…'))
})

test('a failed run says which part failed and why, and it is asked only once', async () => {
  const jobs: Record<string, object[]> = {
    1: [{ id: 11, name: 'Build', conclusion: 'success' }, { id: 12, name: 'Deploy', conclusion: 'failure' }],
    2: [{ id: 21, name: 'Deploy', conclusion: 'timed_out' }],
    3: [{ id: 31, name: 'Deploy', conclusion: 'failure', steps: [{ name: 'Push', conclusion: 'failure' }] }],
    4: [{ id: 41, name: 'Deploy', conclusion: 'success' }],
  }
  const web = answerRoutes({
    'check-runs/12/': [
      { annotation_level: 'warning', message: 'Old version' },
      { annotation_level: 'failure', message: 'No access' },
    ],
    'check-runs/': [],
    '/jobs': (url: URL) => ({ jobs: jobs[url.pathname.split('/').at(-2) ?? ''] }),
  })
  assert.deepEqual(await runFailure('org/repo', 1), { job: 'Deploy', reason: 'No access.' })
  assert.deepEqual(await runFailure('org/repo', 2), { job: 'Deploy', reason: 'It stopped at "Deploy".' })
  assert.deepEqual(await runFailure('org/repo', 3), { job: 'Deploy', reason: 'It stopped at "Push".' })
  assert.equal(await runFailure('org/repo', 4), null)
  const asked = web.mock.calls.length
  await runFailure('org/repo', 1)
  assert.equal(web.mock.calls.length, asked)
})
