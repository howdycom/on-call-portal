import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import { productOf } from '../src/lib/config.ts'
import type { QueueSettings } from '../src/lib/settings.ts'
import { getMergeQueue, glanceAtMergeQueue, loadMergeQueue } from '../src/lib/sources/merge-queue.ts'
import { ago, NOW } from './support/fixtures.ts'
import { checkRun, githubQueue, labeled, queueNode } from './support/queue.ts'

const RULES = productOf('shop').mergeQueue as QueueSettings
const TURN = RULES.processingLabel

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.stubEnv('GITHUB_TOKEN', 'token')
  await rm('.cache', { recursive: true, force: true })
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
})
afterEach(() => void vi.useRealTimers())

async function read(world: Parameters<typeof githubQueue>[0], rules = RULES) {
  const github = githubQueue(world)
  connect(NOW, github.answer)
  const queue = await loadMergeQueue('shop', rules)
  return { queue, asked: github.asked }
}

test('the queue says which one has the turn, what goes next in order, and what it passes over', async () => {
  const { queue, asked } = await read({
    pages: [
      [
        queueNode(10, { title: '[SHOP-1] Pay later' }),
        queueNode(11, { labels: ['bug', TURN], events: [labeled(TURN, 2), labeled(TURN, 0.5)], commit: null }),
        queueNode(12, { mergeable: 'CONFLICTING', author: null }),
      ],
      [queueNode(13, { labels: ['checkout'], mergeable: 'UNKNOWN' }), queueNode(14, { isDraft: true, commit: { at: ago(7), state: 'FAILURE' } })],
    ],
    state: '{"MERGE_QUEUE_YIELD_COUNTS":"10:1"}',
  })
  assert.deepEqual(queue.merging, {
    number: 11,
    title: 'Change 11',
    url: 'https://github.test/pull/11',
    author: 'ana',
    reason: 'Label: bug',
    since: ago(0.5),
  })
  assert.deepEqual(
    queue.next.map(({ number, reason }) => [number, reason]),
    [
      [13, 'Label: checkout'],
      [10, 'Has a ticket. Gave up its turn once'],
    ],
  )
  assert.deepEqual(
    queue.skipped.map(({ number, reason, author }) => [number, reason, author]),
    [
      [12, 'Merge conflict', null],
      [14, 'Still a draft', 'ana'],
    ],
  )
  assert.deepEqual([queue.product, queue.lastMergeAt], ['shop', ago(1)])
  assert.equal(queue.url, 'https://github.com/acme/shop/pulls?q=is%3Apr%20is%3Aopen%20label%3A%22ready%20to%20merge%22')
  // One question for each page, and none about the checks of a pull request that something else stops.
  assert.deepEqual(
    asked.map(({ q, branch, after }) => [q, branch, after]),
    [null, '1'].map((after) => ['repo:acme/shop is:pr is:open base:develop label:"ready to merge"', 'refs/heads/develop', after]),
  )
})

test('only a check that is needed stops a pull request, also while another one is pending', async () => {
  const unsettled = (state: string) => ({ commit: { at: ago(7), state } })
  const { queue, asked } = await read({
    pages: [
      [
        queueNode(1, unsettled('FAILURE')),
        queueNode(2, unsettled('PENDING')),
        queueNode(3, unsettled('ERROR')),
        queueNode(4, unsettled('FAILURE')),
        queueNode(5),
      ],
    ],
    checks: {
      1: [checkRun('Tests', 'FAILURE'), checkRun('Preview', 'FAILURE', { isRequired: false }), checkRun('Lint', 'TIMED_OUT')],
      2: [checkRun('Tests', 'ACTION_REQUIRED'), checkRun('Deploy', null)],
      3: [{ __typename: 'StatusContext', context: 'lock', state: 'ERROR', createdAt: ago(1), isRequired: true }],
      4: [checkRun('Tests', 'CANCELLED'), checkRun('Lint', 'FAILURE'), checkRun('Lint', 'SUCCESS', { databaseId: 2 })],
    },
  })
  assert.deepEqual(
    queue.skipped.map(({ number, reason }) => [number, reason]),
    [
      [1, 'Failed: Tests, Lint'],
      [2, 'Failed: Tests'],
      [3, 'Failed: lock'],
    ],
  )
  assert.deepEqual(queue.next.map(({ number }) => number), [4, 5])
  assert.deepEqual(asked.flatMap(({ number }) => number ?? []).sort(), [1, 2, 3, 4])
})

test('a queue that also takes the ones with failed checks shows them in their place, and does not ask about them', async () => {
  const pages = [[queueNode(1), queueNode(2, { labels: ['urgent'], commit: { at: ago(7), state: 'FAILURE' } })]]
  const checks = { 2: [checkRun('Tests', 'FAILURE')] }
  const { queue, asked } = await read({ pages, checks }, { ...RULES, evictOnRequiredFail: false })
  assert.deepEqual([queue.next.map(({ number }) => number), queue.skipped, asked.length], [[2, 1], [], 1])
  const strict = await read({ pages, checks })
  assert.deepEqual([strict.queue.next.map(({ number }) => number), strict.queue.skipped.map(({ number }) => number)], [[1], [2]])
})

test('a pull request that the queue sends to the end keeps waiting since it was marked as ready', async () => {
  const READY = RULES.readyLabel
  /** The queue takes the label off, and puts it back some seconds later. */
  const again = (hours: number, seconds = 1) => [labeled(READY, hours, 'UnlabeledEvent'), labeled(READY, hours - seconds / 3600)]
  const since = async (events: object[], over: object = {}) =>
    (await read({ pages: [[queueNode(1, { events, ...over })]], state: '{"MERGE_QUEUE_YIELD_COUNTS":"1:2"}' })).queue.waitingSince
  assert.equal(await since([...again(3.4), ...again(1.8)]), ago(5))
  assert.equal(await since([...again(3.4), ...again(1.8)], { labels: [TURN] }), ago(5))
  assert.equal(await since(again(3, 60)), ago(5))
  // Somebody took it out of the queue for a while.
  assert.equal(await since([...again(3, 61), ...again(1)]), ago(3 - 61 / 3600))
  // GitHub only tells the last events, so the first time that it was marked can be missing.
  assert.equal(await since([], { timelineItems: { nodes: [...again(3), ...again(1)] } }), ago(3 - 1 / 3600))
})

test('a pull request waits since the last thing that stopped it', async () => {
  const since = async (over: Parameters<typeof queueNode>[1], world: object = {}) =>
    (await read({ pages: [[queueNode(1, over)]], ...world })).queue.waitingSince
  assert.equal(await since({}), ago(5))
  assert.equal(await since({ approvedAt: ago(4) }), ago(4))
  assert.equal(await since({ approvedAt: null, commit: { at: ago(3.5), state: null } }), ago(3.5))
  assert.equal(await since({ events: [{ __typename: 'ReadyForReviewEvent', createdAt: ago(3) }] }), ago(3))
  assert.equal(await since({ events: [labeled('do not merge', 2, 'UnlabeledEvent')] }), ago(2))
  assert.equal(await since({ events: [labeled('docs', 2, 'UnlabeledEvent'), labeled('docs', 1)] }), ago(5))
  assert.equal(await since({ mergeable: 'CONFLICTING' }), null)
  // The queue brings up to date whoever has the turn, and that commit does not start its wait again.
  assert.equal(await since({ commit: { at: ago(1), state: 'SUCCESS' } }, { state: '{"MERGE_QUEUE_YIELD_COUNTS":"1:1"}' }), ago(5))
})

test('the one with the turn waits since it got it, or since before when it had it more than once', async () => {
  const turn = queueNode(1, { labels: [TURN], events: [labeled(TURN, 2)] })
  const since = async (node: object, state?: string) => (await read({ pages: [[node]], ...(state ? { state } : {}) })).queue.waitingSince
  assert.equal(await since(turn), ago(2))
  assert.equal(await since(turn, '{"MERGE_QUEUE_YIELD_COUNTS":"1:2"}'), ago(5))
  assert.equal(await since(queueNode(1, { labels: [TURN] })), ago(5))
})

test('when nothing merged for hours, a check that passed late counts too', async () => {
  const world = {
    checks: {
      1: [checkRun('Tests', 'SUCCESS', { completedAt: ago(1) }), checkRun('Preview', 'SUCCESS', { completedAt: ago(0.5), isRequired: false })],
      2: [{ __typename: 'StatusContext', context: 'lock', state: 'SUCCESS', createdAt: ago(2), isRequired: true }, checkRun('Tests', null)],
    },
    lastMergeAt: ago(6),
  }
  const one = await read({ pages: [[queueNode(1)]], ...world })
  assert.equal(one.queue.waitingSince, ago(1))
  const pending = await read({ pages: [[queueNode(2, { commit: { at: ago(7), state: 'PENDING' } })]], ...world })
  assert.equal(pending.queue.waitingSince, ago(2))
  assert.equal(pending.asked.length, 2, 'the checks are read once')
  const recent = await read({ pages: [[queueNode(1, { approvedAt: ago(2) })]], ...world })
  assert.deepEqual([recent.queue.waitingSince, recent.asked.length], [ago(2), 1])
  const again = await read({ pages: [[queueNode(1)]], ...world, state: '{"MERGE_QUEUE_YIELD_COUNTS":"1:1"}' })
  assert.deepEqual([again.queue.waitingSince, again.asked.length], [ago(5), 1])
})

test('a repository where nothing was merged, and with no notes, still has a queue', async () => {
  const { queue } = await read({ pages: [[queueNode(1)]], state: null, lastMergeAt: null })
  assert.deepEqual([queue.lastMergeAt, queue.waitingSince, queue.next.length], [null, ago(5), 1])
})

test('a product without a queue asks nothing, and one that fails says why', async () => {
  let requests = 0
  connect(NOW, () => {
    requests += 1
    return Response.json({ message: 'Bad credentials' }, { status: 401 })
  })
  assert.deepEqual([await getMergeQueue('studio'), await glanceAtMergeQueue('studio'), requests], [null, null, 0])
  const failed = await getMergeQueue('shop')
  assert.equal(failed?.state, 'error')
  assert.ok(requests > 0)
})

test('a page that only wants to know if it moves does not wait for a long queue', async () => {
  const github = githubQueue({ pages: [[queueNode(1)]] })
  let answer = () => {}
  const slow = new Promise<void>((resolve) => (answer = resolve))
  connect(NOW, ((address: string, init?: RequestInit) => slow.then(() => github.answer(address, init))) as never)
  assert.deepEqual(await glanceAtMergeQueue('shop'), { state: 'error', error: 'It is still loading.', at: NOW })
  answer()
  const loaded = await getMergeQueue('shop')
  assert.equal(loaded?.state === 'ok' && loaded.data.next.length, 1)
  assert.equal((await glanceAtMergeQueue('shop'))?.state, 'ok')
})
