import assert from 'node:assert/strict'
import { test } from 'vitest'
import { productOf } from '../src/lib/config.ts'
import { inOrder, latestOf, needOf, orderReason, pauseOf, placeOf, skipReason, yieldsIn, type ReadyPull } from '../src/lib/merge-queue.ts'
import type { QueueSettings } from '../src/lib/settings.ts'
import { ago, releaseInfo, stage } from './support/fixtures.ts'
import { readyPull } from './support/queue.ts'

/** Urgent, bug and checkout go first, in that order. */
const RULES = productOf('shop').mergeQueue as QueueSettings

test('each pull request waits in a group, and says why it is in it', () => {
  const cases: [Partial<ReadyPull>, number, string][] = [
    [{ labels: ['urgent'], title: '[HOTFIX] Pay again' }, 1, 'Label: urgent'],
    [{ labels: ['bug'], title: '[hotfix] Pay again' }, 1, 'Hotfix'],
    [{ labels: ['checkout', 'bug'] }, 2, 'Label: bug'],
    [{ labels: ['checkout'], title: '[TECH] Update' }, 3, 'Label: checkout'],
    [{ title: '[#12] Pay later' }, 4, 'Has a ticket'],
    [{ title: '[SHOP-12] Pay later' }, 4, 'Has a ticket'],
    [{ author: null }, 5, 'No ticket'],
    [{ title: '[TECH] Update' }, 6, 'Its title goes after the rest'],
    [{ author: 'dependabot[bot]', labels: ['urgent'] }, 7, 'Its author goes last'],
    [{ author: 'app/Dependabot' }, 7, 'Its author goes last'],
  ]
  for (const [over, tier, why] of cases) assert.deepEqual(placeOf(readyPull(1, over), RULES), { tier, why }, JSON.stringify(over))
  const bare = { ...RULES, tier1Labels: [] }
  assert.deepEqual(placeOf(readyPull(1, { labels: ['bug'], title: '[HOTFIX] Pay' }), bare), { tier: 1, why: 'Hotfix' })
  assert.deepEqual(placeOf(readyPull(1, { title: '[#1] Pay' }), bare), { tier: 2, why: 'Has a ticket' })
})

test('inside a group, who gave up its turn waits for the rest, and then the oldest goes first', () => {
  const pulls = [
    readyPull(9, { createdAt: ago(30), yields: 2 }),
    readyPull(8, { createdAt: ago(20), yields: 1 }),
    readyPull(7, { createdAt: ago(5) }),
    readyPull(6, { createdAt: ago(5) }),
    readyPull(5, { createdAt: ago(8) }),
    readyPull(4, { createdAt: ago(1), labels: ['bug'], yields: 3 }),
  ]
  assert.deepEqual(
    inOrder(pulls, RULES).map((pull) => [pull.number, orderReason(pull, RULES)]),
    [
      [4, 'Label: bug. Gave up its turn 3 times'],
      [5, 'No ticket'],
      [6, 'No ticket'],
      [7, 'No ticket'],
      [8, 'No ticket. Gave up its turn once'],
      [9, 'No ticket. Gave up its turn 2 times'],
    ],
  )
})

test('a pull request that cannot go in says what stops it first', () => {
  const stopped = (over: Partial<ReadyPull>) => skipReason(readyPull(1, over), RULES)
  assert.equal(stopped({}), null)
  assert.equal(stopped({ reviewDecision: null }), null)
  assert.equal(stopped({ labels: ['Do Not Merge'], draft: true }), 'Held by the label Do Not Merge')
  assert.equal(stopped({ draft: true, reviewDecision: 'CHANGES_REQUESTED' }), 'Still a draft')
  assert.equal(stopped({ reviewDecision: 'CHANGES_REQUESTED', conflict: true }), 'Changes requested')
  assert.equal(stopped({ reviewDecision: 'REVIEW_REQUIRED', conflict: true }), 'Needs an approval')
  assert.equal(stopped({ conflict: true, failed: ['Tests'] }), 'Merge conflict')
  assert.equal(stopped({ failed: ['Tests', 'Lint'] }), 'Failed: Tests, Lint')
  assert.equal(skipReason(readyPull(1, { failed: ['Tests'] }), { ...RULES, evictOnRequiredFail: false }), null)
})

test('the notes of the queue say who gave up its turn, and may be missing or broken', () => {
  assert.deepEqual([...yieldsIn('{"MERGE_QUEUE_PR":"3","MERGE_QUEUE_YIELD_COUNTS":"118:2,117:1"}')], [[118, 2], [117, 1]])
  for (const state of [null, '', '{}', '{"MERGE_QUEUE_YIELD_COUNTS":""}', '<html>']) assert.equal(yieldsIn(state).size, 0)
})

test('the newest moment ignores the ones that are not known', () => {
  assert.equal(latestOf([ago(3), null, ago(1), undefined, ago(2)]), ago(1))
  assert.equal(latestOf([null, undefined]), null)
})

test('merges are paused by a lock, or by a release that says so', () => {
  const lock = { locked: true, detail: 'Paused by a release', url: 'https://run.test' }
  assert.deepEqual(pauseOf(releaseInfo({ lock }), null), { detail: 'Paused by a release', url: 'https://run.test' })
  const paused = { detail: 'Merges are paused by a release', url: null }
  assert.deepEqual(pauseOf(releaseInfo(), stage({ pausesMerges: true })), paused)
  const link = { label: 'Open', url: 'https://pull.test' }
  assert.deepEqual(pauseOf(null, stage({ pausesMerges: true, link })), { ...paused, url: 'https://pull.test' })
  assert.deepEqual([pauseOf(releaseInfo(), stage()), pauseOf(null, null)], [null, null])
})

test('a repaired pull request says what it needs from a person, and nothing when the queue has it', () => {
  const HOLD = 'do not merge'
  const need = ({ running = [], ...over }: Partial<ReadyPull> & { running?: string[] }, hold: string | null = HOLD, rules = RULES) =>
    needOf({ ...readyPull(1, { labels: hold ? [HOLD] : [], ...over }), running }, rules, hold)
  assert.equal(need({}), 'Only needs to be read')
  assert.equal(need({ labels: ['ready to merge', HOLD] }), 'Only needs to be read')
  assert.equal(need({ failed: ['Tests'] }), 'Failed: Tests')
  // Also in a queue that gives them their turn, because without the label it does not have it.
  assert.equal(need({ failed: ['Tests'] }, HOLD, { ...RULES, evictOnRequiredFail: false }), 'Failed: Tests')
  assert.equal(need({ conflict: true }), 'Merge conflict')
  assert.equal(need({ reviewDecision: 'CHANGES_REQUESTED', failed: ['Tests'] }), 'Changes requested')
  assert.equal(need({}, null), 'Needs the label ready to merge')
  assert.equal(need({ labels: [HOLD] }, null), 'Held by the label do not merge')
  assert.equal(need({ labels: ['ready to merge'] }, null), null)
  assert.equal(need({ labels: ['ready to merge'], conflict: true }, null), 'Merge conflict')
})

test('a repaired pull request also says which checks still run, because reading it is not enough yet', () => {
  const need = (running: string[], over: Partial<ReadyPull> = {}, hold: string | null = 'do not merge') =>
    needOf({ ...readyPull(1, { labels: hold ? [hold] : [], ...over }), running }, RULES, hold)
  assert.equal(need(['Tests']), 'Needs to be read. Still running: Tests')
  assert.equal(need(['Tests', 'Lint', 'Types']), 'Needs to be read. Still running: Tests, Lint, Types')
  assert.equal(need(['Tests', 'Lint', 'Types', 'Build', 'Docs']), 'Needs to be read. Still running: Tests, Lint, Types and 2 more')
  assert.equal(need(['Tests'], {}, null), 'Needs the label ready to merge. Still running: Tests')
  assert.equal(need(['Tests'], { failed: ['Lint'] }), 'Failed: Lint')
  assert.equal(need(['Tests'], { labels: ['ready to merge'] }, null), null, 'the queue has it, and waits for the checks')
})
