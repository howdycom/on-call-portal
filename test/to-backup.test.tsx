// @vitest-environment jsdom
import { asRequest, AUDIENCE, signedIn, signInKeys } from './support/request.ts'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { getByText } from '@testing-library/dom'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import SchedulePage from '../src/app/on-call/schedule/page.tsx'
import type { SlackHistoryMessage } from '../src/lib/on-call/alerts.ts'
import { notifyFindings, notifyRound } from '../src/lib/on-call/notify.ts'
import { readOnCall } from '../src/lib/on-call/store.ts'
import type { OnCallState } from '../src/lib/on-call/types.ts'
import { NOW, team } from './support/fixtures.ts'
import { serve, wordsOf } from './support/pages.tsx'

/** The real rounds, schedule and page. Only Slack, the sign-in of Google and what the demo has outside are made up. */
const [ANA, BETO, SUPPORT] = ['UANA00001', 'UBETO0001', 'C0000000004'] as const
const MINUTE = 60_000
const ts = (minute: number) => `${NOW / 1000 + minute * 60}.000000`

const seen = Object.fromEntries([1, 2, 3, 4].map((last) => [`C000000000${last}`, ts(0)]))
const save = (over: Partial<OnCallState> = {}) => writeFileSync('data/on-call.json', JSON.stringify(team({ seen, ...over })))

let support: SlackHistoryMessage[]
let answers: Record<string, () => Response>
let tried: { to: string; text: string }[]
const refuses = (error: string) => () => Response.json({ ok: false, error })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  for (const name of ['ON_CALL_SLACK_TOKEN', 'GITHUB_TOKEN', 'K_SERVICE']) vi.stubEnv(name, 'token')
  vi.stubEnv('IAP_AUDIENCE', AUDIENCE)
  vi.spyOn(console, 'error')
  support = [{ ts: ts(1), user: 'UCLIENT01', text: 'It does not open' }]
  answers = {}
  tried = []
  connect(NOW, (address, init) => {
    const { host, pathname, searchParams } = new URL(address)
    if (host === 'metadata.google.internal') return Response.json({ access_token: 'token', expires_in: 3600 })
    if (pathname === '/api/conversations.history') {
      return Response.json({ ok: true, messages: searchParams.get('channel') === SUPPORT ? support : [] })
    }
    if (pathname !== '/api/chat.postMessage') return signInKeys(address)
    const { channel, text } = JSON.parse(String(init?.body)) as { channel: string; text: string }
    tried.push({ to: channel, text })
    return answers[channel]?.() ?? Response.json({ ok: true })
  })
  mkdirSync('data', { recursive: true })
  save()
})
afterEach(() => void vi.useRealTimers())

/** Who Slack was asked to write to in the round of a minute. */
async function round(minute: number) {
  tried = []
  vi.setSystemTime(NOW + minute * MINUTE)
  await notifyRound('token')
  return tried.map(({ to }) => to)
}
const told = async () => (await readOnCall()).seen[SUPPORT]
async function badge() {
  const page = await asRequest(signedIn('beto@acme.test'), 'render', () => SchedulePage()).result.then(serve)
  return wordsOf(getByText(page, 'Slack messages').closest('summary'))
}

test('what Slack does not deliver to who is on call goes to the backup once, and Schedule says it until it works', async () => {
  answers = { [ANA]: refuses('channel_not_found') }
  assert.deepEqual(await round(2), [ANA, BETO])
  assert.match(tried[1]?.text ?? '', /\nAna Paz is on call, but Slack did not deliver this to them, so this comes to you\.$/)
  assert.equal(await told(), ts(1))
  // A round with nothing new does not hide it.
  assert.deepEqual(await round(3), [])
  assert.match(
    await badge(),
    /To the backupThe messages for Ana Paz go to Beto Ruiz\. Slack refused the message: channel_not_found\.$/,
  )

  support.push({ ts: ts(4), user: 'UCLIENT01', text: 'It opens again' })
  answers = {}
  assert.deepEqual(await round(5), [ANA])
  assert.doesNotMatch(tried[0]?.text ?? '', /so this comes to you/)
  assert.match(await badge(), /OnWho is on call gets a direct message for each new message$/)
})

test('when it may have arrived, nobody else gets it, and it is tried again', async () => {
  answers = { [ANA]: () => new Response('Bad gateway', { status: 502 }) }
  assert.deepEqual(await round(2), [ANA])
  assert.equal(await told(), ts(0))
  assert.match(await badge(), /FailingSlack answered with an error \(502\)/)
  // With these, Slack answers but does not say that the message did not arrive.
  for (const error of ['internal_error', 'fatal_error', 'ratelimited', 'one_that_is_new', undefined]) {
    answers = { [ANA]: () => Response.json({ ok: false, error }) }
    assert.deepEqual(await round(3), [ANA], error)
    assert.equal(await told(), ts(0))
    assert.match(await badge(), /FailingSlack refused the message: (\w+|no reason given)\.$/)
  }
  answers = {}
  assert.deepEqual(await round(4), [ANA])
  assert.equal(await told(), ts(1))
})

test('when Slack delivers it to neither of them, it stays pending and the portal says why', async () => {
  answers = { [ANA]: refuses('channel_not_found'), [BETO]: refuses('messages_tab_disabled') }
  assert.deepEqual(await round(2), [ANA, BETO])
  assert.equal(await told(), ts(0))
  assert.match(await badge(), /FailingSlack refused the message: channel_not_found\.$/)
  answers = { [ANA]: refuses('channel_not_found') }
  assert.deepEqual(await round(3), [ANA, BETO])
  assert.equal(await told(), ts(1))
})

test('without a backup, the portal says why it fails until Slack delivers it', async () => {
  save({ rotations: [{ from: '2026-12-21', onCall: ['ana'], releases: ['beto'] }] })
  answers = { [ANA]: refuses('channel_not_found') }
  assert.deepEqual(await round(2), [ANA])
  assert.match(await badge(), /FailingSlack refused the message: channel_not_found\.$/)
  answers = {}
  assert.deepEqual(await round(3), [ANA])
  assert.match(await badge(), /OnWho is on call gets a direct message/)
})

test('a problem that the portal finds goes to the backup too', async () => {
  answers = { [ANA]: refuses('channel_not_found') }
  let minute = 0
  // It is told when a second check finds it too, and each round shows what was read before while it reads again.
  await vi.waitFor(async () => {
    minute += 2
    vi.setSystemTime(NOW + minute * MINUTE)
    await notifyFindings('token', Date.now())
    assert.ok(tried.length > 0)
  })
  assert.deepEqual(
    tried.map(({ to }) => to),
    [ANA, BETO],
  )
  assert.match(tried[1]?.text ?? '', /\nSlack did not deliver this to Ana Paz, so this comes to you\.$/)
})
