import assert from 'node:assert/strict'
import { test } from 'vitest'
import { ALERT_CHANNELS, type SlackChannel, type SlackHistoryMessage } from '../src/lib/on-call/alerts.ts'
import { noticesOf, noticeText, PEOPLE_CHANNELS, plainLink, recipient, slackLink, type Notice } from '../src/lib/on-call/notices.ts'
import { directMessageToken, tellsFindings } from '../src/lib/on-call/notify.ts'
import type { OnCallState, Person } from '../src/lib/on-call/types.ts'

const HEALTH = ALERT_CHANNELS[1] as SlackChannel
const SUPPORT = PEOPLE_CHANNELS[0] as SlackChannel
const NOW = Date.parse('2026-12-22T14:00:00Z')
const person = (id: string): Person => ({ id, name: `Name ${id}`, slackId: `U${id}`, email: null, lead: false })
const ME = person('a')

const ts = (minutes: number) => `${NOW / 1000 + minutes * 60}.000100`
const said = (minutes: number, over: Partial<SlackHistoryMessage> = {}): SlackHistoryMessage => ({
  ts: ts(minutes),
  user: 'Uclient',
  text: 'Acme cannot sign in',
  ...over,
})
const alert = (minutes: number, over: Partial<SlackHistoryMessage> = {}): SlackHistoryMessage => ({
  ts: ts(minutes),
  user: 'Usentry',
  bot_id: 'B1',
  text: `<https://x.sentry.io/issues/${minutes + 100}/|*HTTP 500 GET /x*>`,
  ...over,
})
const count = (channel: SlackChannel, ...messages: SlackHistoryMessage[]) => noticesOf(channel, messages, ts(-1), ME).length

test('each new alert is told with its title, and each message of Ops without what it says', () => {
  const [first] = noticesOf(HEALTH, [alert(0), alert(-5)], ts(-1), ME)
  assert.equal(first?.title, 'HTTP 500 GET /x')
  assert.match(first?.url ?? '', /\/archives\/C0000000002\/p\d+$/)
  const ops = noticesOf(SUPPORT, [said(5), said(0)], ts(-1), ME)
  assert.deepEqual(
    ops.map(({ title }) => title),
    [null, null],
  )
  assert.doesNotMatch(noticeText(ops, slackLink), /Acme/)
})

test('people talking in an alert channel are one message, also when the talk started before', () => {
  assert.equal(count(HEALTH, said(0), said(10), said(35), said(60)), 1)
  assert.equal(count(HEALTH, said(0), said(31)), 2)
  assert.equal(count(HEALTH, said(-10), said(5)), 0)
  assert.equal(count(HEALTH, said(0), alert(1), said(2)), 2)
})

test('what nobody has to look at is not told', () => {
  assert.equal(count(SUPPORT, said(0, { subtype: 'channel_join' })), 0)
  assert.equal(count(SUPPORT, said(0, { user: 'Ua' })), 0)
  assert.equal(count(SUPPORT, said(0, { reactions: [{ name: 'eyes', users: ['Ua'], count: 1 }] })), 0)
  assert.equal(count(SUPPORT, said(0, { reactions: [{ name: 'white_check_mark', users: ['Ub'], count: 1 }] })), 0)
  assert.equal(count(SUPPORT, said(0, { reactions: [{ name: 'eyes', users: ['Ub'], count: 1 }] })), 1)
  assert.equal(count(HEALTH, said(0, { user: 'USLACKBOT', text: 'Reminder' })), 0)
  assert.equal(count(HEALTH, alert(0, { text: '<https://app.datadoghq.com/monitors/1|Triggered: [TEST] x>' })), 0)
  assert.equal(count(HEALTH, alert(0, { text: '<https://app.datadoghq.com/monitors/1|Recovered: x>' })), 0)
  assert.equal(count(HEALTH, alert(0, { username: 'Deployment Bot', text: ':white_check_mark: Released' })), 0)
})

test('a tool the portal does not know is still told', () => {
  const [unknown] = noticesOf(HEALTH, [alert(0, { text: 'Something odd' })], ts(-1), ME)
  assert.equal(unknown?.title, null)
  assert.equal(count(SUPPORT, said(0, { subtype: 'file_share', text: '' })), 1)
})

const notice = (at: number, title: string | null): Notice => ({ channel: '#x', at, title, url: `https://s/${at}` })

test('what arrives together goes in one message', () => {
  assert.equal(noticeText([], plainLink), '')
  assert.equal(
    noticeText([notice(1, 'A <b> & c')], slackLink),
    'New alert in #x: <https://s/1|A &lt;b&gt; &amp; c>\nReact to it with 👀 if you take it.',
  )
  assert.match(noticeText([notice(1, null)], slackLink), /^<https:\/\/s\/1\|New message> in #x\n/)
  const many = noticeText(
    Array.from({ length: 12 }, (_, index) => notice(12 - index, `T${12 - index}`)),
    plainLink,
  ).split('\n')
  assert.match(many[0] ?? '', /^12 new messages/)
  assert.deepEqual([many[1], many[10], many[11]], ['• #x: T1', '• #x: T10', 'And 2 more.'])
})

test('without a Slack ID for who is on call, the backup is told and knows why', () => {
  const state = (without: string[]): OnCallState => ({
    version: 1,
    people: ['a', 'b', 'c'].map((id) => ({ ...person(id), slackId: without.includes(id) ? null : `U${id}` })),
    rotations: [{ from: '2026-12-21', onCall: ['a', 'b', 'c'], releases: ['c', 'a', 'b'] }],
    confirmed: true,
    covers: [],
    changes: [],
    sent: [],
    seen: {},
    found: {},
    phones: {},
    calls: null,
  })
  const first = recipient(state([]), NOW)
  assert.deepEqual([first?.person.id, first?.backup?.id], ['a', 'b'])
  assert.equal(recipient(state(['b']), NOW)?.backup, undefined)
  const instead = recipient(state(['a']), NOW)
  assert.deepEqual([instead?.person.id, instead?.insteadOf], ['b', 'Name a'])
  assert.match(noticeText([notice(1, 'T')], plainLink, instead ?? {}), /Name a is on call but has no Slack ID/)
  assert.equal(recipient(state(['a', 'b', 'c']), NOW), null)
})

test('direct messages are on as soon as there is a token, unless somebody turns them off', () => {
  assert.equal(directMessageToken({}), null)
  assert.equal(directMessageToken({ ON_CALL_SLACK_TOKEN: 'x' }), 'x')
  assert.equal(directMessageToken({ ON_CALL_SLACK_TOKEN: 'x', ON_CALL_SLACK_DM: 'off' }), null)
})

test('what the portal finds by itself is not told until somebody turns it on', () => {
  const values = [undefined, '', 'off', 'on']
  assert.deepEqual(
    values.map((value) => tellsFindings({ ON_CALL_SLACK_DM_FINDINGS: value })),
    [false, false, false, true],
  )
})

test('somebody without a Slack ID still hears about what others wrote', () => {
  const eyes = [{ name: 'eyes', users: ['Ub'], count: 1 }]
  assert.equal(noticesOf(SUPPORT, [said(0, { reactions: eyes })], ts(-1), { ...ME, slackId: null }).length, 1)
})
