import assert from 'node:assert/strict'
import { test } from 'vitest'
import { withKnownRuns, type WorkflowRun } from '../src/lib/sources/github-client.ts'

const run = (id: number, day: number, conclusion: string | null, updatedHour = 1): WorkflowRun => ({
  id,
  event: 'push',
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  created_at: `2026-12-${day}T00:00:00Z`,
  updated_at: `2026-12-${day}T0${updatedHour}:00:00Z`,
  head_sha: `sha${id}`,
  html_url: `https://github.com/acme/example/actions/runs/${id}`,
  display_title: `Run ${id}`,
  actor: null,
})

const ids = (runs: WorkflowRun[]) => runs.map((item) => item.id)

test('an old list from GitHub does not hide the newest release', () => {
  const known = [run(3, 22, 'success'), run(2, 19, 'failure'), run(1, 18, 'success')]
  const runs = withKnownRuns(known, [run(2, 19, 'failure'), run(1, 18, 'success'), run(0, 17, 'success')], 3)
  assert.deepEqual(ids(runs), [3, 2, 1])
  assert.equal(runs[0]?.conclusion, 'success')
})

test('a finished run does not go back to running', () => {
  const runs = withKnownRuns([run(1, 22, 'success', 3)], [run(1, 22, null, 1)], 3)
  assert.equal(runs[0]?.conclusion, 'success')
})

test('new runs and new results are taken', () => {
  const runs = withKnownRuns([run(1, 21, null, 1)], [run(2, 22, null, 1), run(1, 21, 'failure', 2)], 3)
  assert.deepEqual(ids(runs), [2, 1])
  assert.equal(runs[1]?.conclusion, 'failure')
})

test('a run that is tried again shows its new state', () => {
  const runs = withKnownRuns([run(1, 21, 'failure', 1)], [run(1, 21, null, 4)], 3)
  assert.equal(runs[0]?.status, 'in_progress')
})
