import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import { productOf } from '../src/lib/config.ts'
import type { QueueSettings, RepairSettings } from '../src/lib/settings.ts'
import { getRepairs, loadRepairs } from '../src/lib/sources/repairs.ts'
import { ago, NOW } from './support/fixtures.ts'
import { checkRun, githubQueue, repairNode, triedNode } from './support/queue.ts'

const RULES = productOf('shop').mergeQueue as QueueSettings
const REPAIRS = RULES.repairs as RepairSettings
const HOLD = REPAIRS.holdLabel
const DAY = 24

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.stubEnv('GITHUB_TOKEN', 'token')
  await rm('.cache', { recursive: true, force: true })
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
})
afterEach(() => void vi.useRealTimers())

async function read(world: Parameters<typeof githubQueue>[0]) {
  const github = githubQueue(world)
  connect(NOW, github.answer)
  return { repairs: await loadRepairs('shop', RULES, REPAIRS), asked: github.asked }
}

const repairedAt = (hours: number, login: string | null = 'bot'): { put: [string, number, string | null][] } => ({
  put: [
    [HOLD, hours, login],
    [REPAIRS.label, hours, login],
  ],
})

test('the ones that wait for a person are told with what each one needs, and the oldest repair goes first', async () => {
  const { repairs, asked } = await read({
    repaired: {
      open: [
        repairNode(1, repairedAt(2)),
        repairNode(2, { ...repairedAt(30), checks: 'FAILURE' }),
        repairNode(3, { ...repairedAt(9), reviewDecision: 'CHANGES_REQUESTED', author: null }),
        repairNode(4, { ...repairedAt(50), mergeable: 'CONFLICTING' }),
        // The queue has it already.
        repairNode(5, { ...repairedAt(60), labels: [RULES.readyLabel] }),
        repairNode(6, { ...repairedAt(1), labels: [], checks: null }),
      ],
    },
    // The check that fails because of the hold is not one that it needs.
    checks: { 2: [checkRun('Tests', 'FAILURE'), checkRun('Hold', 'FAILURE', { isRequired: false })] },
  })
  assert.deepEqual(
    repairs.waiting.map(({ number, reason }) => [number, reason]),
    [
      [4, 'Merge conflict'],
      [2, 'Failed: Tests'],
      [3, 'Changes requested'],
      [1, 'Only needs to be read'],
      [6, 'Needs the label ready to merge'],
    ],
  )
  assert.deepEqual(repairs.waiting[2], {
    number: 3,
    title: 'Change 3',
    url: 'https://github.test/pull/3',
    author: null,
    reason: 'Changes requested',
    repairedAt: ago(9),
  })
  const since = ago(14 * DAY).replace('.000', '')
  assert.deepEqual(
    asked.flatMap(({ q }) => q ?? []).sort(),
    [
      `repo:acme/shop is:pr base:develop is:closed closed:>=${since} label:"queue repaired"`,
      'repo:acme/shop is:pr base:develop is:open label:"queue repaired"',
      `repo:acme/shop is:pr base:develop updated:>=${since} -label:"queue repaired" in:comments "${REPAIRS.attemptText}"`,
    ],
  )
  assert.deepEqual(asked.flatMap(({ number }) => number ?? []), [2], 'only the one where something did not pass')
})

test('a hold that a person put does not go away by reading the change', async () => {
  const reason = async (put: [string, number, string | null][]) =>
    (await read({ repaired: { open: [repairNode(1, { put })] } })).repairs.waiting[0]?.reason
  const repaired: [string, number, string] = [REPAIRS.label, 5, 'bot']
  assert.equal(await reason([[HOLD, 5, 'bot'], repaired]), 'Only needs to be read')
  assert.equal(await reason([[HOLD, 5, 'bot'], repaired, [HOLD, 1, 'ana']]), `Held by the label ${HOLD}`)
  assert.equal(await reason([repaired]), `Held by the label ${HOLD}`)
  // Nobody knows who it was when the account is gone, or when GitHub does not tell the event.
  assert.equal(await reason([[HOLD, 5, null], [REPAIRS.label, 5, null]]), `Held by the label ${HOLD}`)
  assert.equal(await reason([]), `Held by the label ${HOLD}`)
})

test('the results count the repairs of the last 14 days, and an older one can still wait', async () => {
  const merged = (hours: number) => ({ state: 'MERGED', mergedAt: ago(hours) })
  const { repairs } = await read({
    repaired: {
      open: [repairNode(1, repairedAt(13 * DAY)), repairNode(2, repairedAt(15 * DAY)), repairNode(3, { put: [] }), repairNode(4, { commits: { nodes: [] } })],
      closed: [
        repairNode(5, { ...repairedAt(3 * DAY), ...merged(50) }),
        repairNode(6, { put: [[HOLD, 90, 'ana'], [REPAIRS.label, 80, 'bot']], ...merged(20), author: null }),
        repairNode(7, { ...repairedAt(3 * DAY), state: 'CLOSED' }),
        repairNode(8, { ...repairedAt(20 * DAY), ...merged(9) }),
        repairNode(9, { ...repairedAt(4 * DAY, null), ...merged(60) }),
      ],
    },
  })
  assert.deepEqual([repairs.repaired, repairs.closed, repairs.failed], [6, 1, 0])
  assert.deepEqual(
    repairs.merged.map(({ number, held }) => [number, held]),
    // Only the repairer holds a repair, and nobody knows who it was when the account is gone.
    [
      [6, false],
      [5, true],
      [9, false],
    ],
  )
  assert.deepEqual(repairs.merged[0], {
    number: 6,
    title: 'Change 6',
    url: 'https://github.test/pull/6',
    author: null,
    repairedAt: ago(80),
    mergedAt: ago(20),
    held: false,
  })
  assert.deepEqual(
    repairs.waiting.map(({ number, repairedAt: at }) => [number, at]),
    [
      [3, null],
      [2, ago(15 * DAY)],
      [1, ago(13 * DAY)],
      [4, ago(5)],
    ],
  )
})

test('the ones that it could not repair are known by what it wrote in the last 14 days', async () => {
  const words = 'I changed nothing. This was the Only automatic attempt for this pull request.'
  const { repairs } = await read({
    repaired: {
      tried: [
        triedNode(['Looks good', 9], [words, 8]),
        triedNode([words, 13 * DAY]),
        // It was tried before, and only somebody else wrote in these days. GitHub also finds words that are only alike.
        triedNode([words, 15 * DAY], ['Any news?', 2]),
        triedNode(['An automatic attempt for this', 3]),
      ],
    },
  })
  assert.deepEqual([repairs.failed, repairs.repaired], [2, 0])
})

test('a product that nobody repairs asks nothing, and one that fails says why', async () => {
  let requests = 0
  connect(NOW, () => {
    requests += 1
    return Response.json({ message: 'Bad credentials' }, { status: 401 })
  })
  assert.deepEqual([await getRepairs('studio'), await getRepairs('finder'), requests], [null, null, 0])
  assert.equal((await getRepairs('shop'))?.state, 'error')
  assert.ok(requests > 0)
})
