import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import type { SlackHistoryMessage } from '../src/lib/on-call/alerts.ts'
import { CALL_RULES, callAccess, callProblem, callRound, wordsAbout, type CallRules } from '../src/lib/on-call/calls.ts'
import { readOnCall } from '../src/lib/on-call/store.ts'
import type { OnCallState } from '../src/lib/on-call/types.ts'
import { twilioProblem } from '../src/lib/sources/twilio.ts'
import { team } from './support/fixtures.ts'

/** The real rules, over the real schedule. Only the answers of Slack and Twilio are made up. */
const MINUTE = 60_000
/** A Tuesday at 20:00 in Buenos Aires. */
const NIGHT = Date.parse('2026-12-22T23:00:00Z')
const [SITES, SHOP, STUDIO] = ['C0000000001', 'C0000000002', 'C0000000003'] as const
const ANA = '+15550100111'
const BETO = '+15550100122'
const ZONE = 'America/Argentina/Buenos_Aires'
const PHONES = { ana: { number: ANA, timeZone: ZONE }, beto: { number: BETO, timeZone: ZONE } }
const ACCESS = {
  ON_CALL_CALLS: 'on',
  ON_CALL_SLACK_TOKEN: 'slack-token',
  ON_CALL_TWILIO_ACCOUNT: 'AC1',
  ON_CALL_TWILIO_KEY: 'SK1',
  ON_CALL_TWILIO_SECRET: 'a-secret',
  ON_CALL_TWILIO_FROM: '+15550100100',
}

let start: number
let slack: Record<string, SlackHistoryMessage[] | 'broken'>
let refused: Record<string, () => Response>
let made: { minute: number; to: string; form: URLSearchParams; headers: Headers; address: string }[]

function outside(address: string, init?: RequestInit): Response | null {
  const url = new URL(address)
  if (url.pathname === '/api/conversations.history') {
    const messages = slack[url.searchParams.get('channel') as string] ?? []
    if (messages === 'broken') return Response.json({ ok: false, error: 'not_in_channel' })
    const oldest = Number(url.searchParams.get('oldest'))
    return Response.json({ ok: true, messages: messages.filter(({ ts }) => Number(ts) >= oldest && Number(ts) * 1000 <= Date.now()) })
  }
  if (url.host !== 'api.twilio.com') return null
  const form = new URLSearchParams(String(init?.body))
  const to = form.get('To') as string
  made.push({ minute: (Date.now() - start) / MINUTE, to, form, headers: new Headers(init?.headers), address })
  return refused[to]?.() ?? Response.json({ sid: 'CA1' }, { status: 201 })
}

const save = (over: Partial<OnCallState> = {}) => {
  mkdirSync('data', { recursive: true })
  writeFileSync('data/on-call.json', JSON.stringify(team({ phones: PHONES, ...over })))
}

beforeEach(async () => {
  start = NIGHT
  slack = {}
  refused = {}
  made = []
  vi.useFakeTimers({ toFake: ['Date'], now: NIGHT })
  vi.spyOn(console, 'error')
  connect(NIGHT, outside)
  save({ confirmed: false })
  await minutes(0)
  save()
})
afterEach(() => vi.useRealTimers())

/** The portal at each of these minutes. */
async function minutes(from: number, to = from) {
  for (let minute = from; minute <= to; minute += 1) {
    vi.setSystemTime(start + minute * MINUTE)
    await callRound(callAccess(ACCESS) as NonNullable<ReturnType<typeof callAccess>>)
  }
}
const calls = () => made.map(({ minute, to }) => [minute, to])

const at = (minute: number, text: string, over: Partial<SlackHistoryMessage> = {}): SlackHistoryMessage => ({
  ts: ((start + minute * MINUTE) / 1000).toFixed(6),
  bot_id: 'B1',
  text,
  ...over,
})
const down = (minute: number, over?: Partial<SlackHistoryMessage>) => at(minute, 'Incident started on Acme Shop', over)
const up = (minute: number) => at(minute, 'Incident resolved on Acme Shop')
const monitor = (minute: number, state: string, id = 8801, over?: Partial<SlackHistoryMessage>) =>
  at(minute, `<https://app.datadoghq.com/monitors/${id}|${state}: [Shop] Payments of John & Co are slow>`, over)
const reaction = (name: string) => ({ reactions: [{ name, count: 1, users: ['USOMEBODY'] }] })

test('an urgent alert at night calls who is on call twice and then the backup, and no more', async () => {
  slack = { [SITES]: [down(-1)] }
  await minutes(0, 40)
  assert.deepEqual(calls(), [[0, ANA], [5, ANA], [10, BETO]])
  const [{ address, form, headers }] = made as [(typeof made)[number]]
  assert.equal(address, 'https://api.twilio.com/2010-04-01/Accounts/AC1/Calls.json')
  assert.equal(headers.get('authorization'), `Basic ${Buffer.from('SK1:a-secret').toString('base64')}`)
  assert.equal(form.get('From'), '+15550100100')
  const said =
    'This is the on-call portal of Acme. The shop is down. Nobody has taken it yet. React to it with eyes in Slack, and the calls will stop.'
  assert.equal(form.get('Twiml'), `<Response><Say>${said}</Say><Pause length="1"/><Say>${said}</Say></Response>`)
  assert.equal(callProblem(), null)
})

test('what the alert says is never read aloud, and the words cannot change the call', async () => {
  slack = { [SHOP]: [monitor(0, 'Triggered')] }
  await minutes(0)
  assert.doesNotMatch(made[0]?.form.get('Twiml') ?? '', /John/)
  const rules: CallRules = { from: 18, to: 9, alerts: [{ alert: 'uptime-A', says: '</Say><Dial>1</Dial> A & B!' }] }
  assert.match(wordsAbout(['uptime-A'], rules), /A & B! Nobody/)
  const access = { ...(callAccess(ACCESS) as NonNullable<ReturnType<typeof callAccess>>), rules }
  slack = { [SITES]: [at(1, 'Incident started on A')] }
  vi.setSystemTime(start + MINUTE)
  await callRound(access)
  assert.match(made[1]?.form.get('Twiml') ?? '', /&lt;\/Say&gt;&lt;Dial&gt;1&lt;\/Dial&gt; A &amp; B!/)
})

test('a 👀 or a ✅ from anybody stops the calls, in any of the channels where it arrived', async () => {
  for (const name of ['eyes', 'white_check_mark']) {
    made = []
    save()
    slack = { [SITES]: [down(0)], [SHOP]: [down(0.1)] }
    await minutes(1, 3)
    slack = { [SITES]: [down(0, reaction(name))], [SHOP]: [down(0.1)] }
    await minutes(4, 20)
    assert.deepEqual(calls(), [[1, ANA]], name)
    assert.equal((await readOnCall()).calls, null)
  }
})

test('one that recovers stops too, and the next one calls again even if somebody took the old one', async () => {
  slack = { [SITES]: [down(0, reaction('eyes')), up(10), down(100), up(103), down(200)] }
  await minutes(0, 202)
  assert.deepEqual(calls(), [[100, ANA], [200, ANA]])
})

test('who is already on it is not called when it comes and goes', async () => {
  slack = { [SITES]: [down(0, reaction('eyes')), up(10), down(20), up(30), down(40)] }
  await minutes(0, 60)
  assert.deepEqual(calls(), [])
})

test('one that was closed and arrives again later calls again', async () => {
  slack = { [SHOP]: [monitor(0, 'Triggered', 8801, reaction('white_check_mark')), monitor(30, 'Re-Triggered')] }
  await minutes(0, 31)
  assert.deepEqual(calls(), [[30, ANA]])
})

test('one app that somebody took, or that recovers, does not silence another one of the same monitor', async () => {
  const app = (minute: number, state: string, name: string, over?: Partial<SlackHistoryMessage>) =>
    at(minute, `<https://app.datadoghq.com/monitors/8801|${state}: [Shop] App keeps restarting: ${name}>`, over)
  slack = { [SHOP]: [app(0, 'Triggered', 'shop-worker', reaction('eyes')), app(20, 'Triggered', 'shop-web')] }
  await minutes(0, 21)
  assert.deepEqual(calls(), [[20, ANA]])

  made = []
  save()
  slack = { [SHOP]: [app(0, 'Triggered', 'shop-worker'), app(0, 'Triggered', 'shop-web'), app(3, 'Recovered', 'shop-worker')] }
  await minutes(0, 6)
  assert.deepEqual(calls(), [[0, ANA], [5, ANA]])
  // It is said once, whatever number of apps there are.
  assert.equal(made[0]?.form.get('Twiml')?.split('</Say>')[0]?.match(/Payments are too slow/g)?.length, 1)
  slack = { [SHOP]: [app(0, 'Triggered', 'shop-web'), app(7, 'Recovered', 'shop-web')] }
  await minutes(7, 20)
  assert.equal(made.length, 2)
  assert.equal((await readOnCall()).calls, null)
})

test('the calls that a version before this one saved, with only the monitor, go on where they were', async () => {
  const app = (minute: number, state: string, name: string, over?: Partial<SlackHistoryMessage>) =>
    at(minute, `<https://app.datadoghq.com/monitors/8801|${state}: [Shop] App keeps restarting: ${name}>`, over)
  const both = [app(0, 'Triggered', 'shop-worker'), app(0, 'Triggered', 'shop-web')]
  const saved = (madeBefore: number, minute: number) =>
    save({ calls: { alerts: ['datadog-8801'], made: madeBefore, at: start + minute * MINUTE } })

  // All the calls were made, and nobody took it: it does not start again.
  slack = { [SHOP]: both }
  saved(3, 10)
  await minutes(11, 20)
  assert.deepEqual(calls(), [])

  // One was made, and the alert is too old to start: the other two are still made.
  saved(1, 70)
  await minutes(71, 90)
  assert.deepEqual(calls(), [[75, ANA], [80, BETO]])

  // One that somebody took stops, even when another channel cannot be read. One that cannot be read goes on.
  made = []
  slack = { [SHOP]: [app(0, 'Triggered', 'shop-web', reaction('eyes'))], [SITES]: 'broken' }
  saved(1, 70)
  await minutes(71, 90)
  assert.deepEqual(calls(), [])
  slack = { [SHOP]: 'broken' }
  saved(1, 70)
  await minutes(71, 76)
  assert.deepEqual(calls(), [[75, ANA]])
})

test('a warning and what is not in the list do not call', async () => {
  slack = { [SHOP]: [monitor(0, 'Warn'), monitor(0, 'Triggered', 9999)], [SITES]: [at(0, 'Incident started on Acme Studio')] }
  await minutes(0, 12)
  slack = { [SHOP]: [monitor(12, 'Triggered'), monitor(14, 'Re-Warn')] }
  await minutes(13, 30)
  assert.deepEqual(calls(), [[13, ANA]])
})

test('after hours is where the person on call is, and the whole weekend', async () => {
  const callsAt = async (moment: string, timeZone?: string) => {
    made = []
    start = Date.parse(moment)
    save(timeZone ? { phones: { ana: { number: ANA, timeZone }, beto: PHONES.beto } } : { phones: { beto: PHONES.beto } })
    slack = { [SITES]: [down(0)] }
    await minutes(0)
    return made.length
  }
  assert.equal(await callsAt('2026-12-22T20:00:00Z', ZONE), 0)
  assert.equal(await callsAt('2026-12-22T20:00:00Z', 'Europe/Madrid'), 1)
  assert.equal(await callsAt('2026-12-22T21:00:00Z', ZONE), 1)
  assert.equal(await callsAt('2026-12-23T11:59:00Z', ZONE), 1)
  assert.equal(await callsAt('2026-12-23T12:00:00Z', ZONE), 0)
  assert.equal(await callsAt('2026-12-26T15:00:00Z', ZONE), 1)
  // Without a phone there is no zone either, so it is the one of the portal.
  assert.equal(await callsAt('2026-12-22T20:00:00Z'), 0)
  assert.equal(await callsAt('2026-12-22T21:00:00Z'), 1)
})

test('one that is still waiting when the day ends calls then, but an old one does not', async () => {
  start = Date.parse('2026-12-22T20:40:00Z')
  slack = { [SITES]: [down(0)], [SHOP]: [monitor(-60, 'Triggered')] }
  await minutes(0, 21)
  assert.deepEqual(calls(), [[20, ANA]])
  assert.deepEqual((await readOnCall()).calls?.alerts, ['uptime-Acme Shop'])
})

test('another alert joins the calls that are going on, and starts new ones when they are over', async () => {
  slack = { [SITES]: [down(0)], [SHOP]: [monitor(2, 'Triggered')], [STUDIO]: [monitor(20, 'Triggered', 8802)] }
  await minutes(0, 21)
  assert.deepEqual(calls(), [[0, ANA], [5, ANA], [10, BETO], [20, ANA]])
  const said = made.map(({ form }) => (form.get('Twiml') as string).split('</Say>')[0])
  assert.doesNotMatch(said[0] as string, /Payments/)
  assert.match(said[1] as string, /The shop is down\. Payments are too slow\. Nobody/)
  assert.match(said[3] as string, /The shop is down\. Payments are too slow\. Studio cannot export videos\./)
})

test('without the phone of who is on call, the calls go to the backup', async () => {
  save({ phones: { beto: PHONES.beto } })
  slack = { [SITES]: [down(0)] }
  await minutes(0, 12)
  assert.deepEqual(calls(), [[0, BETO], [5, BETO], [10, BETO]])
})

test('a call that Twilio refuses goes to the other person at once, and the portal says why without the number', async () => {
  refused = { [ANA]: () => Response.json({ code: 21215, message: `Not authorized to call ${ANA}`, status: 400 }, { status: 400 }) }
  slack = { [SITES]: [down(0)] }
  await minutes(0)
  assert.deepEqual(calls(), [[0, ANA], [0, BETO]])
  assert.equal(callProblem(), 'The Twilio account is not allowed to call that country.')
  assert.doesNotMatch(vi.mocked(console.error).mock.calls.map((words) => words.map(String).join(' ')).join('\n'), /5550100/)
  await minutes(1)
  assert.equal(made.length, 2)
})

test('when nobody can be called, it tries again every minute until it can', async () => {
  const broken = () => {
    throw new TypeError('fetch failed')
  }
  refused = { [ANA]: broken, [BETO]: broken }
  slack = { [SITES]: [down(0)] }
  await minutes(0, 1)
  assert.deepEqual(calls(), [[0, ANA], [0, BETO], [1, ANA], [1, BETO]])
  assert.equal(callProblem(), 'Twilio did not answer.')
  refused = {}
  made = []
  await minutes(2, 20)
  assert.deepEqual(calls(), [[2, ANA], [7, ANA], [12, BETO]])
  assert.equal(callProblem(), null)
})

test('without any phone, or without anybody on call, the portal says it', async () => {
  slack = { [SITES]: [{ ...at(0, 'Is it down for you too?'), bot_id: undefined, user: 'USOMEBODY' }, down(0)] }
  for (const nobody of [{ phones: {} }, { rotations: [] }]) {
    save(nobody)
    await minutes(0)
    assert.deepEqual(calls(), [])
    assert.equal(callProblem(), 'Neither who is on call nor the backup has a phone in the portal.')
  }
})

test('a channel that cannot be read does not silence the others, nor forget what was going on in it', async () => {
  slack = { [SITES]: [down(0)] }
  await minutes(0)
  slack = { [SITES]: 'broken', [SHOP]: [monitor(1, 'Triggered')] }
  await minutes(1, 5)
  assert.deepEqual(calls(), [[0, ANA], [5, ANA]])
  assert.match(made[1]?.form.get('Twiml') ?? '', /The shop is down\. Payments are too slow/)
  assert.equal(callProblem(), 'The portal is not in #site-alerts. Invite it there.')
})

test('nobody is called until a lead confirms the order, and one round never runs over another', async () => {
  save({ confirmed: false })
  slack = { [SITES]: [down(0)] }
  await minutes(0)
  assert.deepEqual(calls(), [])
  save()
  await Promise.all([minutes(1), minutes(1)])
  assert.deepEqual(calls(), [[1, ANA]])
})

test('the calls are off unless they are turned on and everything they need is there', () => {
  assert.ok(callAccess(ACCESS))
  assert.equal(callAccess(ACCESS, null), null)
  for (const name of Object.keys(ACCESS)) assert.equal(callAccess({ ...ACCESS, [name]: undefined }), null, name)
  assert.equal(callAccess({ ...ACCESS, ON_CALL_CALLS: 'yes' }), null)
  assert.deepEqual([CALL_RULES?.from, CALL_RULES?.to], [18, 9])
})

test('every refusal of Twilio has its words, and an answer that is not of Twilio too', async () => {
  const words = (body: unknown, status = 400) => twilioProblem(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }))
  assert.equal(await words({ code: 20003 }, 401), 'Twilio does not accept the access of the portal.')
  assert.equal(await words('<html>', 401), 'Twilio does not accept the access of the portal.')
  assert.equal(await words({ code: 21211 }), 'Twilio says that this number cannot be called.')
  assert.equal(await words({ code: 99999 }), 'Twilio did not start the call (error 99999).')
  assert.equal(await words(null, 503), 'Twilio did not start the call (503).')
})
