import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import {
  ALERT_CHANNELS,
  alertAbout,
  careOf,
  groupAlerts,
  openAlerts,
  readAlert,
  ruleOf,
  type AlertChannel,
  type SlackAlert,
  type SlackHistoryMessage,
} from '../src/lib/on-call/alerts.ts'
import { GUIDE } from '../src/lib/on-call/guide.ts'
import type { OnCallState, Person } from '../src/lib/on-call/types.ts'
import { loadAlerts, NOT_CONNECTED, slackProblem } from '../src/lib/sources/slack.ts'
import type { Finding } from '../src/lib/types.ts'

const NOW = Date.parse('2026-12-22T14:00:00Z')
const HOUR = 3_600_000
const [CRITICAL, , STUDIO] = ALERT_CHANNELS as [AlertChannel, AlertChannel, AlertChannel]

const person = (id: string): Person => ({ id, name: `Name ${id}`, slackId: `U${id}`, email: null, lead: false })
const state: OnCallState = {
  version: 1,
  people: ['a', 'b', 'c'].map(person),
  rotations: [{ from: '2026-12-14', onCall: ['a', 'b', 'c'], releases: ['c', 'a', 'b'] }],
  confirmed: true,
  covers: [],
  changes: [],
  sent: [],
  seen: {},
  found: {},
  phones: {},
  calls: null,
}

const message = (over: Partial<SlackHistoryMessage>, at = NOW - HOUR): SlackHistoryMessage => ({
  ts: `${Math.floor(at / 1000)}.000100`,
  bot_id: 'B1',
  ...over,
})
const sentry = (title: string, code: string | null, issue = '71') => ({
  blocks: [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `:red_circle: <https://x.sentry.io/issues/${issue}/?a=1&amp;b=2|*${title}*>` },
    },
    ...(code ? [{ type: 'section', text: { type: 'mrkdwn', text: `\`\`\`${code}\`\`\`` } }] : []),
    { type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Resolve' } }] },
  ],
})
const datadog = (title: string) => ({
  attachments: [
    {
      title,
      title_link: 'https://app.datadoghq.com/monitors/356?from=1',
      text: 'Execution: studio-export-license-production-qdg2w',
    },
  ],
})
const read = (over: Partial<SlackHistoryMessage>, at?: number, channel = STUDIO) => {
  const alert = readAlert(message(over, at), channel)
  assert.ok(alert)
  return alert
}
const react = (...users: string[]) => ({ name: 'eyes', users, count: users.length })
const check = (...users: string[]) => ({ name: 'white_check_mark', users, count: users.length })
const only = (...alerts: SlackAlert[]) => {
  const [group] = groupAlerts(alerts)
  assert.ok(group)
  return group
}

test('alerts of each tool are read from their own format', () => {
  const error = read(sentry('ServerResponse.?', 'HTTP 500 POST /other'))
  assert.deepEqual(
    [error.key, error.source, error.title, error.product],
    ['sentry-71', 'Sentry', 'HTTP 500 POST /other', 'studio'],
  )
  assert.equal(read(sentry('transcription_degraded', null)).title, 'transcription_degraded')
  const labelled = read(sentry('Error', 'Problem: Sign-up rejected (score 0.6). Domain <http://client.example|client.example>'))
  assert.deepEqual([labelled.title, labelled.hosts], ['Sign-up rejected (score 0.6)', []])
  const monitor = read(datadog('Triggered: [production] Studio export license verification failed'))
  assert.deepEqual(
    [ruleOf(monitor.key), monitor.title, monitor.recovered],
    ['datadog-356', 'Studio export license verification failed', false],
  )
  assert.ok(read(datadog('Recovered: [production] Studio export license verification failed')).recovered)
  const down = read({ text: ':red_circle: *Incident started on Shop Store*\n<https://shop.example.com>' }, NOW, CRITICAL)
  assert.deepEqual([down.title, down.hosts, down.recovered], ['Shop Store is down', ['shop.example.com'], false])
  assert.ok(read({ text: ':large_green_circle: *Incident resolved on Shop Store*' }).recovered)
  assert.equal(read({ username: 'Deployment Bot', text: ':warning: API release failed\nmore' }).title, 'API release failed')
})

test('what is not an alert is left out', () => {
  const none = (over: Partial<SlackHistoryMessage>) => assert.equal(readAlert(message(over), STUDIO), null)
  none({ bot_id: undefined, text: 'See <https://x.sentry.io/issues/71/|*this*>' })
  none({ thread_ts: '1.0', ...sentry('Error', null) })
  none(datadog('Triggered: [TEST] [production] Studio export license verification failed'))
  none({ username: 'Deployment Bot', text: ':white_check_mark: Released' })
  none({ username: 'Reminder', text: 'Update the rotation' })
})

test('each app that a monitor watches is an alert of its own, whether its name is the end of the title or Datadog adds it', () => {
  const HOUR_AGO = NOW - HOUR
  for (const [web, worker] of [
    ['[Prod] App keeps restarting: shop-web.example.com', '[Prod] App keeps restarting: shop-worker.example.com'],
    ['Too many logs (only production) on service:shop-web', 'Too many logs (only production) on service:shop-worker'],
  ] as const) {
    const eyes = { reactions: [react('Ub')] }
    const groups = groupAlerts([
      read({ ...datadog(`Triggered: ${worker}`), ...eyes }, HOUR_AGO),
      read(datadog(`Triggered: ${web}`), HOUR_AGO + 1000),
      read(datadog(`Recovered: ${worker}`), HOUR_AGO + 2000),
    ])
    const { open } = openAlerts(groups, [], state, NOW)
    assert.deepEqual(
      open.map(({ group, care }) => [group.latest.title, care.state]),
      [[web.replace('[Prod] ', ''), 'waiting']],
    )
    assert.deepEqual([...new Set(groups.map(({ key }) => ruleOf(key)))], ['datadog-356'])
  }
  assert.deepEqual(['uptime-Shop 1', 'sentry-71'].map(ruleOf), ['uptime-Shop 1', 'sentry-71'])
})

test('the name of a monitor is shown whole, without clients or people, and what names the alert does not have it', () => {
  const { title, key } = read(datadog('Triggered: [Shop] Sync failed for "Acme". Tell someone@example.com now'))
  assert.equal(title, 'Sync failed for …. Tell … now')
  assert.match(key, /^datadog-356-[0-9a-f]{12}$/)
  // However long it is, two apps can be told apart.
  const long = `The background worker of the shop uses more than 90% of its memory for ten minutes in production`
  const names = ['web', 'worker'].map((app) => `${long}: shop-${app}.example.com`)
  assert.deepEqual(names.map((name) => read(datadog(`Triggered: ${name}`)).title), names)
})

test('the title of an alert does not show clients or people', () => {
  const title = (code: string) => read(sentry('Error', code)).title
  assert.equal(title('company "Acme" was locked: Account 001000000000EXAMPL'), 'company … was locked')
  assert.equal(title('No mailbox for someone@example.com today'), 'No mailbox for … today')
  assert.equal(title('Owner 005000000000EXAMPL is missing'), 'Owner … is missing')
  assert.ok(title('word '.repeat(60)).length <= 90)
})

test('eyes from who is on call mean that person is on it', () => {
  const alert = (...reactions: SlackHistoryMessage['reactions'] & object) => only(read({ ...sentry('Error', null), reactions }))
  const care = (...reactions: SlackHistoryMessage['reactions'] & object) => careOf(alert(...reactions), state, 'onCall', NOW)
  assert.deepEqual(care(), { state: 'waiting', who: null })
  assert.deepEqual(care({ name: 'thumbsup', users: ['Ub'], count: 1 }), { state: 'waiting', who: null })
  assert.deepEqual(care(react('Uc', 'Ub')), { state: 'onIt', who: 'Name b' })
  assert.deepEqual(care(react('Uc')), { state: 'other', who: 'Name c' })
  assert.deepEqual(care(react('Uoutside')), { state: 'other', who: null })
  assert.deepEqual(care({ name: 'eyes', users: [], count: 1 }), { state: 'other', who: null })
  assert.deepEqual(care(react('Ub'), check('Uc')), { state: 'done', who: 'Name c' })
})

test('who was on call when the alert arrived also counts', () => {
  const lastWeek = only(read({ ...sentry('Error', null), reactions: [react('Ua')] }, NOW - 3 * 24 * HOUR))
  assert.deepEqual(careOf(lastWeek, state, 'onCall', NOW), { state: 'onIt', who: 'Name a' })
  const today = only(read({ ...sentry('Error', null), reactions: [react('Ua')] }))
  assert.equal(careOf(today, state, 'onCall', NOW).state, 'other')
})

test('an alert that repeats keeps its eyes, but not after it was closed', () => {
  const again = read(datadog('Triggered: Session lost'), NOW - HOUR)
  const taken = read({ ...datadog('Triggered: Session lost'), reactions: [react('Ub')] }, NOW - 5 * HOUR)
  const closed = read({ ...datadog('Triggered: Session lost'), reactions: [react('Ub'), check('Ub')] }, NOW - 5 * HOUR)
  assert.equal(only(taken, again).times, 2)
  assert.equal(careOf(only(taken, again), state, 'onCall', NOW).state, 'onIt')
  assert.equal(careOf(only(closed, again), state, 'onCall', NOW).state, 'waiting')
})

const finding = (over: Partial<Finding>): Finding => ({
  id: 'x',
  kind: 'task',
  product: 'studio',
  severity: 'critical',
  title: '',
  detail: '',
  since: null,
  url: null,
  linkLabel: '',
  ...over,
})

test('a problem of the portal finds its alert in Slack', () => {
  const session = only(read(datadog('Triggered: Session lost')))
  const site = only(read({ text: '*Incident started on Shop Store*\n<https://shop.example.com>' }, NOW, CRITICAL))
  const groups = [session, site]
  assert.equal(alertAbout(finding({ part: 'studio-export-license' }), groups), session)
  assert.equal(alertAbout(finding({ part: 'studio-captions' }), groups), null)
  assert.equal(alertAbout(finding({ part: null }), groups), null)
  assert.equal(alertAbout(finding({ kind: 'site', url: 'https://shop.example.com/api/health' }), groups), site)
  assert.equal(alertAbout(finding({ kind: 'site', url: 'https://admin.example.com/api/health' }), groups), null)
})

test('the list shows what nobody took first, without what is closed, over, old or already on the page', () => {
  const at = (issue: string, hours: number, ...reactions: SlackHistoryMessage['reactions'] & object) =>
    read({ ...sentry(`Error ${issue}`, null, issue), reactions }, NOW - hours * HOUR)
  const groups = groupAlerts([
    at('1', 1, react('Ub')),
    at('2', 2),
    at('3', 3, react('Uc')),
    at('4', 4, check('Uc')),
    at('5', 100),
    read(datadog('Triggered: Session lost'), NOW - HOUR),
    read({ text: '*Incident started on Shop Store*' }, NOW - 2 * HOUR),
    read({ text: '*Incident resolved on Shop Store*' }, NOW - HOUR),
  ])
  const { open, done } = openAlerts(groups, [finding({ part: 'studio-export-license' })], state, NOW)
  assert.deepEqual(
    open.map(({ group }) => group.key),
    ['sentry-2', 'sentry-3', 'sentry-1'],
  )
  assert.deepEqual(
    done.map(({ group }) => group.key),
    ['sentry-4'],
  )
})

test('without a token there is no answer, and problems say what to do', async () => {
  await assert.rejects(loadAlerts(''), { message: NOT_CONNECTED })
  assert.match(slackProblem('#x', 'channel_not_found'), /Invite it there/)
  assert.match(slackProblem('#x', 'missing_scope'), /no permission/)
  assert.match(slackProblem('#x', 'invalid_auth'), /token/)
  assert.match(slackProblem('#x', undefined), /no reason given/)
})

test('the channels that are read are the ones of the guide', () => {
  for (const { id, name } of ALERT_CHANNELS) {
    assert.ok(
      GUIDE.channels.some((channel) => channel.name === name && channel.href?.endsWith(`/${id}`)),
      name,
    )
  }
})

test('every page of every channel is read, and one that fails leaves no half answer', async () => {
  const asked: URL[] = []
  const answers = (failing: string | null) => async (address: string | URL | Request) => {
    const url = new URL(String(address))
    asked.push(url)
    const channel = url.searchParams.get('channel')
    if (channel === failing) return Response.json({ ok: false, error: 'channel_not_found' })
    if (channel !== STUDIO.id) return Response.json({ ok: true, messages: [] })
    const second = url.searchParams.get('cursor') === 'next'
    return Response.json({
      ok: true,
      messages: [message(sentry('Error', null, second ? '2' : '1'))],
      response_metadata: { next_cursor: second ? '' : 'next' },
    })
  }
  const mock = vi.spyOn(globalThis, 'fetch').mockImplementation(answers(null))
  const groups = await loadAlerts('token')
  assert.deepEqual(groups.map((group) => group.key).sort(), ['sentry-1', 'sentry-2'])
  assert.equal(asked.length, ALERT_CHANNELS.length + 1)
  assert.ok(asked.every((url) => url.pathname === '/api/conversations.history'))
  mock.mockImplementation(answers(CRITICAL.id))
  await assert.rejects(loadAlerts('token'), /not in #site-alerts/)
})

test('links, headings and channels that write in an unusual way are read too', () => {
  const link = { type: 'rich_text', elements: [{ type: 'link', url: 'https://x.sentry.io/issues/9' }] }
  assert.equal(readAlert(message({ blocks: [link] }), STUDIO)?.key, 'sentry-9')
  const named = { ...link.elements[0], text: 'A name' }
  assert.equal(readAlert(message({ blocks: [named] }), STUDIO)?.title, 'A name')
  const heading = { title: 'Deploy failed in web', text: 'More about it' }
  assert.equal(readAlert(message({ username: 'Deploy bot', attachments: [heading] }), STUDIO)?.title, 'Deploy failed in web')
  assert.equal(readAlert(message({ username: 'Deploy bot', text: ' ' }), STUDIO), null)
  const plain = '<https://app.datadoghq.com/monitors/8|web is slow>'
  assert.equal(readAlert(message({ text: plain }), STUDIO)?.title, 'web is slow')
})

test('eyes count for who is on call without a Slack ID as for somebody else', () => {
  const nobody = { ...state, people: state.people.map((item) => ({ ...item, slackId: null })) }
  const alert = readAlert(message({ text: '<https://x.sentry.io/issues/9|A name>', reactions: [{ name: 'eyes', users: ['Ua'], count: 1 }] }), STUDIO)
  const [only] = groupAlerts(alert ? [alert] : [])
  assert.ok(only)
  assert.deepEqual(careOf(only, nobody, 'onCall', NOW), { state: 'other', who: null })
})

test('Slack says why it does not answer, and a channel without messages is empty', async () => {
  assert.match(slackProblem('#a', 'ratelimited'), /limiting how often/)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ok: true }))
  assert.deepEqual(await loadAlerts('token'), [])
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ ok: true, messages: [{ ts: '1.0', text: 'Hello' }] }),
  )
  assert.deepEqual(await loadAlerts('token'), [])
})
