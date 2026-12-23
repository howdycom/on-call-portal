import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { test } from 'vitest'
import { notifyOnCall } from '../src/lib/on-call/notify.ts'
import type { OnCallState } from '../src/lib/on-call/types.ts'
import { answerWeb } from './support/web.ts'

const NOW = Date.parse('2026-12-22T14:00:00Z')
const OPS = 'C0000000004'
const state: OnCallState = {
  version: 7,
  people: [{ id: 'a', name: 'Name a', slackId: 'Ua', email: null, lead: true }],
  rotations: [{ from: '2026-12-21', onCall: ['a'], releases: ['a'] }],
  confirmed: true,
  covers: [],
  changes: [],
  sent: [],
  seen: {},
  found: {},
  phones: {},
  calls: null,
}

test('a round tells what is new once, tries again after a failure, and starts from now', async () => {
  await mkdir('data')
  const file = 'data/on-call.json'
  const save = (over: Partial<OnCallState>) => writeFile(file, JSON.stringify({ ...state, ...over }))
  const read = async () => JSON.parse(await readFile(file, 'utf8')) as OnCallState

  const at = (seconds: number) => `${NOW / 1000 + seconds}.000000`
  const sent: { channel: string; text: string }[] = []
  let refuse = false
  let broken: string | null = null
  let messages = [{ ts: at(-3600), user: 'Uops', text: 'Old' }]
  answerWeb(async ({ pathname, searchParams }, init) => {
    if (pathname.endsWith('chat.postMessage')) {
      if (refuse) return Response.json({ ok: false, error: 'messages_tab_disabled' })
      sent.push(JSON.parse(String(init.body)) as { channel: string; text: string })
      return Response.json({ ok: true })
    }
    const channel = searchParams.get('channel')
    if (channel === broken) return Response.json({ ok: false, error: 'not_in_channel' })
    return Response.json({ ok: true, messages: channel === OPS ? messages : [] })
  })

  await save({ confirmed: false })
  await notifyOnCall('token', NOW)
  assert.deepEqual((await read()).seen, {})

  await save({})
  await notifyOnCall('token', NOW)
  assert.equal(sent.length, 0)
  assert.equal(Object.keys((await read()).seen).length, 4)

  messages = [{ ts: at(30), user: 'Uops', text: 'New' }, ...messages]
  refuse = true
  await assert.rejects(notifyOnCall('token', NOW + 60_000), /messages_tab_disabled/)
  refuse = false
  broken = 'C0000000001'
  await assert.rejects(notifyOnCall('token', NOW + 120_000), /not in #site-alerts/)
  broken = null
  await notifyOnCall('token', NOW + 180_000)
  assert.deepEqual(
    sent.map(({ channel }) => channel),
    ['Ua'],
  )
  assert.equal((await read()).seen[OPS], at(30))
  assert.equal((await read()).version, 7)
})
