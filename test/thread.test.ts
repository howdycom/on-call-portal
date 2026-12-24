import assert from 'node:assert/strict'
import { test } from 'vitest'
import { connect } from '../demo/network.mjs'
import type { SlackAlert, SlackHistoryMessage } from '../src/lib/on-call/alerts.ts'
import { MAX_LENGTH, MAX_REPLIES, readThread, type Thread } from '../src/lib/on-call/thread.ts'
import { loadThread, NOT_CONNECTED } from '../src/lib/sources/slack.ts'

const at = (minute: number) => `${Date.parse('2026-12-22T14:00:00Z') / 1000 + minute * 60}.000100`
const ALERT: SlackHistoryMessage = { ts: at(0), bot_id: 'B1', text: '<https://acme.sentry.io/issues/71/?a=1&amp;b=2|*upload_failed*>' }
const names: Record<string, string> = { UANA00001: 'Ana Paz' }
const read = (...replies: Partial<SlackHistoryMessage>[]) =>
  readThread([ALERT, ...replies.map((reply, index) => ({ ts: at(index + 1), ...reply }))], (id) => names[id] ?? null)
const wordsOf = (text: string) => read({ text }).replies[0]?.text

test('a thread says who wrote each reply and when, with people by their name', () => {
  const { message, replies, repliesLeftOut, links } = read(
    { user: 'UANA00001', text: 'It was the disk, right <@UBETO0001|Beto>? <@UANA00001> &amp; <!here>' },
    { user: 'UOTHER001', text: 'Yes' },
    { user: 'UBOT00001', username: 'Sentry', text: 'Resolved' },
    { bot_profile: { name: 'Deploy bot' }, attachments: [{ title: 'Deployed', text: 'All good' }] },
    { user: 'UANA00001', text: '' },
  )
  assert.equal(message, '*upload_failed* https://acme.sentry.io/issues/71/')
  assert.deepEqual(links, ['https://acme.sentry.io/issues/71/'])
  assert.equal(repliesLeftOut, 0)
  assert.deepEqual(
    replies.map(({ who, at: time, text }) => [who, time, text]),
    [
      ['Ana Paz', 'Tue 22 Dec, 11:01', 'It was the disk, right somebody outside the on-call team? Ana Paz &'],
      ['somebody outside the on-call team', 'Tue 22 Dec, 11:02', 'Yes'],
      ['Sentry', 'Tue 22 Dec, 11:03', 'Resolved'],
      ['Deploy bot', 'Tue 22 Dec, 11:04', 'Deployed\nAll good'],
      ['Ana Paz', 'Tue 22 Dec, 11:05', 'Only a file or an image'],
    ],
  )
})

const UUID = '3f2b8c1e-9d47-4a56-8e0b-7c1d2f3a4b5c'

test('emails, phones and long ids do not go along, and technical names do', () => {
  assert.equal(wordsOf('Ask <mailto:lee@client.example|lee@client.example> or lee@client.example'), 'Ask … or …')
  assert.equal(wordsOf('Call <tel:+15550100142|+1 555 010 0142>'), 'Call …')
  assert.equal(wordsOf('Account 0015g00000AbCdEFGH, `rec_0a1b2c3d4e5f6a7b` ran for 9 hours'), 'Account …, `rec_0a1b2c3d4e5f6a7b` ran for 9 hours')
  assert.equal(
    wordsOf(`POST /customers/${UUID}/invoices failed for ${UUID}, and /v2/orders/48213?email=lee too, 24/7`),
    'POST /customers/…/invoices failed for …, and /v2/orders/… too, 24/7',
  )
})

test('only the links to our repositories and to the alert in its own tool stay', () => {
  const kept = [
    'https://github.com/acme/shop/pull/7#issuecomment-1',
    'https://github.com/acme/studio/blob/main/docs/runbook.md#export',
    'https://acme.sentry.io/issues/STUDIO-7',
    'https://app.datadoghq.com/monitors/8801',
  ]
  const { links, replies } = read({ text: kept.map((link) => `<${link}?x=1|see>`.replace(/(#[\w-]+)(\?x=1)/, '$2$1')).join(' ') })
  assert.deepEqual(links.slice(1), kept)
  assert.equal(replies[0]?.text, kept.map((link) => `see ${link}`).join(' '))

  for (const link of [
    'https://admin.shop.example/customers/lee',
    'https://github.com/other/shop/pull/7',
    'https://github.com/acme/shop/../../other/pull/7',
    'https://github.com/acme/shop-secrets/pull/7',
    'https://evil.example/https://github.com/acme/shop/pull/7',
    'https://notsentry.io/issues/7',
    'https://evil.example/sentry.io/issues/7',
    'https://datadoghq.com.evil.example/monitors/7',
    'https://app.datadoghq.com/logs?query=lee',
    'http://github.com/acme/shop/pull/7',
    'https://%',
  ]) {
    const other = read({ text: `Look <${link}|here> or <${link}> or ${link}` })
    assert.equal(other.replies[0]?.text, 'Look here … or … or …', link)
    assert.equal(other.links.length, 1, link)
  }
})

test('a label that is an address does not bring back what its link had', () => {
  assert.equal(wordsOf('In <https://admin.shop.example/customers/lee|admin.shop.example/customers/lee>'), 'In …')
  assert.equal(
    wordsOf('In <https://github.com/acme/shop/pull/7|github.com/acme/shop/pull/7>'),
    'In https://github.com/acme/shop/pull/7',
  )
  assert.equal(wordsOf('&lt;https://evil.example/|x&gt; “https://evil.example/” "https://(evil.example"'), '<…|x> “… "…(evil.example"')
})

test('a long message is cut, and of a long thread the last replies stay', () => {
  assert.equal(wordsOf('a'.repeat(MAX_LENGTH)), 'a'.repeat(MAX_LENGTH))
  assert.equal(wordsOf('a '.repeat(MAX_LENGTH))?.length, MAX_LENGTH + 1)
  const replies = Array.from({ length: MAX_REPLIES + 2 }, (_, index) => ({ ts: at(index), text: `Reply ${index}` }))
  const long = readThread([{ ...ALERT, reply_count: replies.length }, ...replies] as Thread, () => null)
  assert.deepEqual([long.replies.length, long.replies[0]?.text, long.repliesLeftOut], [MAX_REPLIES, 'Reply 2', 2])
})

test('one thread is asked to Slack, and a failure says why', async () => {
  const alert = { id: 'C0000000003-1766412000.000100' } as SlackAlert
  await assert.rejects(loadThread(alert), { message: NOT_CONNECTED })

  const asked: [string, string | null][] = []
  let answer: unknown = { ok: true, messages: [ALERT, { ts: at(1), text: 'Hello' }] }
  connect(Date.now(), (address, init) => {
    asked.push([address, new Headers(init?.headers).get('authorization')])
    return Response.json(answer)
  })
  assert.equal((await loadThread(alert, 'token')).length, 2)
  assert.deepEqual(asked, [
    ['https://slack.com/api/conversations.replies?channel=C0000000003&ts=1766412000.000100&limit=200', 'Bearer token'],
  ])

  for (const [failure, reason] of [
    [{ ok: false, error: 'missing_scope' }, /no permission to read this thread/],
    [{ ok: false, error: 'thread_not_found' }, /could not read this thread: thread_not_found/],
    [{ ok: true, messages: [] }, /could not read this thread: no reason given/],
    [{ ok: true }, /could not read this thread: no reason given/],
  ] as const) {
    answer = failure
    await assert.rejects(loadThread(alert, 'token'), reason)
  }
})
