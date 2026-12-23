import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { test } from 'vitest'
import { notifyFindings } from '../src/lib/on-call/notify.ts'
import type { OnCallState } from '../src/lib/on-call/types.ts'
import type { ProductId, TaskHealth } from '../src/lib/types.ts'
import { answerWeb } from './support/web.ts'

const NOW = Date.parse('2026-12-22T14:00:00Z')
const state: OnCallState = {
  version: 7,
  people: [
    { id: 'a', name: 'Name a', slackId: 'Ua', email: null, lead: true },
    { id: 'b', name: 'Name b', slackId: 'Ub', email: null, lead: false },
  ],
  rotations: [{ from: '2026-12-21', onCall: ['a'], releases: ['b'] }],
  confirmed: true,
  covers: [],
  changes: [],
  sent: [],
  seen: {},
  found: {},
  phones: {},
  calls: null,
}
const task: TaskHealth = {
  product: 'finder',
  name: 'cv-worker',
  schedule: '*/5 * * * *',
  scheduleZone: null,
  paused: false,
  lastRunAt: null,
  lastResult: 'failure',
  failingStreak: 4,
  streakCapped: false,
  streakSince: null,
  lastSuccessAt: null,
  url: 'https://console.test/task',
}
const failedRelease = {
  id: '1',
  label: 'v1',
  sha: 'abc',
  startedAt: '2026-12-22T12:00:00Z',
  startKnown: true,
  finishedAt: '2026-12-22T12:30:00Z',
  codeCutAt: '2026-12-22T12:00:00Z',
  result: 'failure',
  by: null,
  url: 'https://github.test/run',
}

test('a problem with no alert in Slack reaches whoever leads it, once, and is tried again after a failure', async () => {
  await mkdir('data')
  await mkdir('.cache')

  // A fresh copy of everything the portal reads, so no round needs the network for it.
  const keep = (key: string, data: unknown) => writeFile(`.cache/${key}.json`, JSON.stringify({ data, at: Date.now() }))
  await keep('slack-alerts', [])
  for (const id of ['shop', 'studio', 'finder'] satisfies ProductId[]) {
    for (const part of ['endpoints', 'services', 'databases']) await keep(`${part}-${id}`, [])
    await keep(`tasks-${id}`, id === 'finder' ? [task] : [])
    await keep(`releases-${id}`, { product: id, releases: id === 'shop' ? [failedRelease] : [], failedAttempts: [] })
    await keep(`stage-${id}`, { product: id, state: 'idle' })
    if (id !== 'studio') await keep(`queue-${id}`, { product: id, merging: null, next: [], skipped: [], waitingSince: null, lastMergeAt: null })
  }

  const file = 'data/on-call.json'
  const save = (over: Partial<OnCallState>) => writeFile(file, JSON.stringify({ ...state, ...over }))
  const read = async () => JSON.parse(await readFile(file, 'utf8')) as OnCallState
  const sent: { channel: string; text: string }[] = []
  let refused: string | null = null
  answerWeb(({ href }, init) => {
    assert.ok(href.endsWith('chat.postMessage'), `Nothing should ask ${href}`)
    const body = JSON.parse(String(init.body)) as { channel: string; text: string }
    if (body.channel === refused) return Response.json({ ok: false, error: 'messages_tab_disabled' })
    sent.push(body)
    return Response.json({ ok: true })
  })
  const round = (minute: number) => notifyFindings('token', NOW + minute * 60_000)
  /** As if everything had been read again, and found the same. */
  const checkAgain = () => {
    const { __portalCache } = globalThis as unknown as { __portalCache: Map<string, { stored: { at: number } }> }
    for (const { stored } of __portalCache.values()) stored.at += 1000
  }

  await save({ confirmed: false })
  await round(0)
  assert.deepEqual((await read()).found, {})

  await save({})
  await round(0)
  assert.equal(sent.length, 0)
  assert.equal(Object.keys((await read()).found).length, 2)

  await round(2)
  assert.equal(sent.length, 0)

  checkAgain()
  refused = 'Ua'
  await assert.rejects(round(2), /messages_tab_disabled/)
  assert.deepEqual(
    sent.map(({ channel }) => channel),
    ['Ub'],
  )
  assert.match(sent[0]?.text ?? '', /^New problem in Shop: <https:\/\/github\.test\/run\|The last production release failed>/)

  refused = null
  await round(3)
  await round(4)
  assert.deepEqual(
    sent.map(({ channel }) => channel),
    ['Ub', 'Ua'],
  )
  assert.match(sent[1]?.text ?? '', /^New problem in Finder: <https:\/\/console\.test\/task\|cv-worker keeps failing>/)

  const { found, version } = await read()
  assert.deepEqual(
    Object.values(found).map(({ told }) => told),
    ['critical', 'critical'],
  )
  assert.equal(version, 7)

  await save({ people: state.people.map((person) => ({ ...person, slackId: null })) })
  await round(0)
  checkAgain()
  await assert.rejects(round(2), /does not know the Slack ID/)
  assert.ok(Object.values((await read()).found).every(({ told }) => told === null))
})
