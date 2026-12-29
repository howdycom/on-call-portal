import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { schedule } from '../demo/company.mjs'
import { connect } from '../demo/network.mjs'
import { POST } from '../src/app/api/copilot/route.ts'
import { portalData } from '../src/lib/copilot/data.ts'
import { MAX_EARLIER, MAX_QUESTION } from '../src/lib/copilot/limits.ts'
import { hasCopilot, mayAsk, QUESTIONS_PER_HOUR } from '../src/lib/copilot/question.ts'
import { getAlerts, refreshScope } from '../src/lib/data.ts'
import type { AlertGroup } from '../src/lib/on-call/alerts.ts'
import { readOnCall } from '../src/lib/on-call/store.ts'
import { claudeSays } from './support/claude.ts'
import { AUDIENCE, signedIn, signInKeys } from './support/request.ts'

/**
 * The real route, over the real sources of the portal. Only what is outside is made up: Acme, as in the demo, the sign-in of
 * Google and the API of Claude.
 */
const NOW = Date.parse('2026-12-22T21:33:38Z')

interface Sent {
  model: string
  system: { text: string; cache_control?: object }[]
  messages: { role: string; content: string }[]
  fallbacks: string
}

let answers: (() => Response)[]
let sent: Sent[]

function outside(address: string, init?: RequestInit): Response | null {
  if (address.startsWith('https://api.anthropic.com/v1/messages')) {
    sent.push(JSON.parse(String(init?.body)) as Sent)
    return (answers.shift() as () => Response)()
  }
  if (address.startsWith('http://metadata.google.internal/')) return Response.json({ access_token: 'token', expires_in: 3600 })
  return signInKeys(address)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.stubEnv('ANTHROPIC_API_KEY', 'a-key')
  vi.stubEnv('GITHUB_TOKEN', 'token')
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
  vi.stubEnv('ON_CALL_SENTRY_TOKEN', 'token')
  vi.stubEnv('ON_CALL_DATADOG_TOKEN', 'token')
  vi.stubEnv('K_SERVICE', 'on-call-portal')
  vi.stubEnv('IAP_AUDIENCE', AUDIENCE)
  mkdirSync('data', { recursive: true })
  writeFileSync('data/on-call.json', JSON.stringify(schedule('2026-12-21')))
  answers = []
  sent = []
  vi.spyOn(console, 'error')
  connect(NOW, outside)
})
afterEach(() => vi.useRealTimers())

/** What the log of the server has. */
const logged = () => vi.mocked(console.error).mock.calls.map(([words]) => words)

const QUESTION = { page: '/releases?product=shop', question: 'Is PR 1480 live?', earlier: [] }
const ask = (body: unknown = QUESTION, headers: Record<string, string> = {}, signal?: AbortSignal) =>
  POST(
    new Request('https://portal.example.com/api/copilot', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin', ...signedIn('ada@example.com'), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
      signal,
    }),
  )
const refusal = async (response: Response) => [response.status, ((await response.json()) as { error: string }).error]

test('a question gets the answer of Claude, with what the portal knows and only the links that are in it', async () => {
  answers = [
    () => claudeSays(['Not yet. It is in ', '[release #4821](https://github.com/acme/shop/', 'pull/4821), [not here](https://evil.example/), [']),
  ]
  const response = await ask()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8')
  assert.equal(response.headers.get('cache-control'), 'no-store, no-transform')
  assert.equal(
    await response.text(),
    'Not yet. It is in [release #4821](https://github.com/acme/shop/pull/4821), not here, \\[',
  )

  const [{ model, fallbacks, system, messages }] = sent as [Sent]
  assert.deepEqual([model, fallbacks], ['claude-sonnet-5-6', 'default'])
  assert.deepEqual(messages, [
    {
      role: 'user',
      content: 'Ada Reyes, from the on-call team, asks from this page of the portal: /releases?product=shop\n\nIs PR 1480 live?',
    },
  ])
  const [rules, data, pulls, alert] = system.map((block) => block.text) as [string, string, string, string]
  assert.match(rules, /Never compare, rank or measure people/)
  assert.match(rules, /<guide>/)
  assert.match(data, /The export license check keeps failing/)
  assert.match(pulls, /It is in release #4821\. Release #4821 needs an approval/)
  assert.match(alert, /The question does not come from an alert/)
  assert.deepEqual(system.map((block) => Boolean(block.cache_control)), [true, true, false, false])
  assert.doesNotMatch(JSON.stringify(system), /@example\.com|a-key/)
  assert.deepEqual(logged(), [])
})

test('who is not in the on-call team can ask too, and the conversation goes along', async () => {
  answers = [() => claudeSays(['Grace.'])]
  const earlier = [{ question: 'Who is on call?', answer: 'Ada.' }]
  const response = await ask({ page: '/', question: ' And next? ', earlier }, signedIn('sales@example.com'))
  assert.equal(await response.text(), 'Grace.')
  assert.deepEqual(sent[0]?.messages, [
    { role: 'user', content: 'Who is on call?' },
    { role: 'assistant', content: 'Ada.' },
    { role: 'user', content: 'Somebody who is not in the on-call team asks from this page of the portal: /\n\nAnd next?' },
  ])
})

/** The alerts of Acme as the portal knows them, and what it asks Slack for. */
async function alertsOfAcme(more: (address: URL) => Response | null = () => null) {
  forget()
  const threads: string[] = []
  connect(NOW, (address: string, init?: RequestInit) => {
    const url = new URL(address)
    if (url.pathname === '/api/conversations.replies') threads.push(`${url.searchParams.get('channel')}-${url.searchParams.get('ts')}`)
    return more(url) ?? outside(address, init)
  })
  const alerts = await getAlerts()
  assert.equal(alerts.state, 'ok')
  const idOf = (title: RegExp) => (alerts.data.find(({ latest }) => title.test(latest.title)) as AlertGroup).latest.id
  return { idOf, threads }
}
const aboutAlert = () => JSON.parse((sent.at(-1)?.system[3]?.text ?? '').split('\n')[1] as string)

test('a question about an alert goes with what the team wrote in its thread, and in no other', async () => {
  const { idOf, threads } = await alertsOfAcme()
  const id = idOf(/Payments take longer/)
  answers = [() => claudeSays(['Ada says that it is the bank. See [#1712](https://github.com/acme/shop/pull/1712).'])]
  const response = await ask({ page: '/on-call', question: 'Explain this alert to me.', alert: id, earlier: [] })
  assert.match(await response.text(), /\[#1712\]\(https:\/\/github\.com\/acme\/shop\/pull\/1712\)/)
  const { title, messagesInSlackThisWeek, thread } = aboutAlert()
  assert.deepEqual([title, messagesInSlackThisWeek], ['Payments take longer than 5 seconds', 1])
  assert.equal(thread.of, 'Tue 22 Dec, 15:23')
  assert.deepEqual(
    thread.replies.map((reply: { who: string; text: string }) => [reply.who, reply.text]),
    [
      ['Ada Reyes', 'Payments go through, but they are slow. The bank says that it is them, and that it takes them a few hours.'],
      ['Grace Lin', 'Ada Reyes should we tell support?'],
      ['Ada Reyes', 'Yes, I told them. With #1712 https://github.com/acme/shop/pull/1712 a slow payment tries again by itself.'],
    ],
  )
  assert.deepEqual(threads, [id])
  assert.doesNotMatch(sent[0]?.system[1]?.text ?? '', /The bank says/)
})

test('an alert that repeated after the page was opened is still the one that was asked about', async () => {
  const again = { ts: `${NOW / 1000 - 60}.000100`, bot_id: 'B1', text: '<https://app.datadoghq.com/monitors/8801|Re-Triggered: Payments>' }
  const before = { ts: `${NOW / 1000 - 9000}.000100`, bot_id: 'B1', text: '<https://app.datadoghq.com/monitors/8801|Triggered: Payments>' }
  const { idOf, threads } = await alertsOfAcme((url) => {
    if (url.pathname === '/api/conversations.replies') return Response.json({ ok: true, messages: [before, { ts: again.ts, user: 'UOTHER001', text: 'On it' }] })
    return url.searchParams.get('channel') === 'C0000000002' ? Response.json({ ok: true, messages: [again, before] }) : null
  })
  answers = [() => claudeSays(['It repeats.'])]
  const first = idOf(/^Payments$/).replace(again.ts, before.ts)
  await (await ask({ ...QUESTION, alert: first })).text()
  assert.deepEqual(threads, [first])
  assert.deepEqual([aboutAlert().title, aboutAlert().messagesInSlackThisWeek], ['Payments', 2])
  assert.equal(aboutAlert().thread.replies[0].who, 'somebody outside the on-call team')
})

test('only the alerts that the portal shows can be asked about', async () => {
  const { threads } = await alertsOfAcme()
  for (const alert of ['C0000000002-1.2', 'C0000000004-1798000000.000100']) {
    answers = [() => claudeSays(['I do not have it.'])]
    await (await ask({ ...QUESTION, alert })).text()
    assert.match(aboutAlert().noData, /no longer has this alert/)
  }
  assert.deepEqual(threads, [])
})

test('when a thread or Slack cannot be read, the copilot knows that it is missing', async () => {
  const { idOf } = await alertsOfAcme((url) =>
    url.pathname === '/api/conversations.replies' ? Response.json({ ok: false, error: 'missing_scope' }) : null,
  )
  const id = idOf(/Payments take longer/)
  answers = [() => claudeSays(['The thread could not be read.']), () => claudeSays(['Slack does not answer.'])]
  await (await ask({ ...QUESTION, alert: id })).text()
  assert.equal(aboutAlert().replies, 3)
  assert.deepEqual(aboutAlert().thread, { noData: 'The Slack app has no permission to read this thread.' })
  assert.deepEqual(logged(), ['The thread of an alert could not be read'])

  forget()
  connect(NOW, (address: string, init?: RequestInit) =>
    address.includes('slack.com') ? new Response('', { status: 500 }) : outside(address, init),
  )
  await (await ask({ ...QUESTION, alert: id })).text()
  assert.match(aboutAlert().noData, /Slack answered with an error/)
})

const about = async (alert: string) => {
  answers = [() => claudeSays(['Here it is.'])]
  await (await ask({ ...QUESTION, alert })).text()
  return aboutAlert()
}

test('a question about an error has how often it happens in Sentry, also when Slack never had it', async () => {
  await alertsOfAcme()
  const { title, history, inSlack, thread } = await about('sentry-5177')
  assert.equal(title, 'The last part of the video did not arrive')
  assert.equal(inSlack, 'No message about it arrived in the alert channels in the last week')
  assert.equal(thread, undefined)
  assert.deepEqual(
    [history.tool, history.name, history.state, history.open],
    ['Sentry', 'STUDIO-8K', 'came back after somebody resolved it', true],
  )
  assert.deepEqual(history.times, {
    sinceItExists: 78,
    last24Hours: 11,
    eachOfTheLast14DaysWithTodayAtTheEnd: '0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 8',
  })
  assert.equal(history.peopleInTheLast14Days, 5)
  assert.deepEqual(
    history.changes.map(({ what }: { what: string }) => what),
    ['came back', 'resolved'],
  )
  assert.match(history.changes[0].when, /^Mon 21 Dec, 15:33 \(27 h ago\)$/)
  assert.equal((await about('sentry-5420')).history.peopleInTheLast14Days, 'Sentry does not know')
  assert.deepEqual(logged(), [])
})

test('a question about a monitor has when it failed before, and one that is also in Slack has its thread too', async () => {
  const { threads } = await alertsOfAcme()
  const alone = await about('datadog-8807')
  assert.deepEqual([alone.inDatadogNow.state, alone.inDatadogNow.parts], ['fails', ['queue:prices']])
  assert.deepEqual([alone.history.days, alone.history.timesItFailed, alone.history.latestChanges.length], [14, 3, 5])
  assert.deepEqual(threads, [])
  const both = await about('datadog-8801')
  assert.deepEqual([both.history.timesItFailed, both.inDatadogNow.state, both.thread.replies.length], [2, 'fails', 3])
  const [message = '', ...others] = threads as string[]
  assert.equal(others.length, 0)
  // From its message in Slack, the answer is the same.
  assert.deepEqual(await about(message), both)
})

test('a question about one app of a monitor has nothing of another one, and a long history says that it is not whole', async () => {
  const group = (name: string, status: string) => ({
    monitor_id: 8801,
    monitor_name: '[Shop] Payments are slow',
    group: name,
    status,
    last_triggered_ts: NOW / 1000 - 3600,
    last_nodata_ts: 0,
  })
  const failed = { attributes: { timestamp: new Date(NOW).toISOString(), attributes: { status: 'error', monitor_groups: ['app:b'] } } }
  const warned = {
    ts: `${NOW / 1000 - 600}.000100`,
    bot_id: 'B1',
    text: '<https://app.datadoghq.com/monitors/8801|Warn: [Shop] Payments are slow on app:a>',
    reactions: [{ name: 'eyes', users: ['UADA00001'], count: 1 }],
  }
  const { idOf, threads } = await alertsOfAcme((url) => {
    if (url.pathname === '/api/v1/monitor/groups/search') {
      const groups = url.searchParams.get('query')?.includes('team:shop') ? [group('app:a', 'Warn'), group('app:b', 'Alert')] : []
      return Response.json({ groups, metadata: { page_count: 1 } })
    }
    if (url.pathname === '/api/v2/events/search') return Response.json({ data: [failed], meta: { page: { after: 'more' } } })
    if (url.pathname === '/api/conversations.replies') return Response.json({ ok: true, messages: [warned] })
    return url.searchParams.get('channel') === 'C0000000002' ? Response.json({ ok: true, messages: [warned] }) : null
  })
  const alone = await about('datadog-8801')
  assert.deepEqual([alone.title, alone.inDatadogNow.state, alone.inDatadogNow.parts], ['Payments are slow', 'fails', ['app:b']])
  assert.deepEqual([alone.care, alone.inSlack, threads.length], [undefined, 'No message about it arrived in the alert channels in the last week', 0])
  assert.equal(alone.history.timesItFailed, 'at least 5, because there are too many to read them all')

  const taken = await about(idOf(/on app:a/))
  assert.deepEqual([taken.title, taken.inDatadogNow.parts, threads.length], ['Payments are slow on app:a', ['app:a'], 1])
  assert.match(taken.care, /👀/)

  const { monitorsOfDatadogThatAreNotWell } = JSON.parse((await portalData(await readOnCall(), [])).now)
  assert.deepEqual(
    monitorsOfDatadogThatAreNotWell.map(({ parts, alertInSlack }: Record<string, unknown>) => [parts, alertInSlack]),
    [
      [['app:a'], taken.care],
      [['app:b'], 'no alert this week'],
    ],
  )
})

test('an alert of a tool that the portal does not read says so', async () => {
  const down = {
    ts: `${NOW / 1000 - 600}.000100`,
    bot_id: 'B3',
    text: 'Incident started on Shop Store',
  }
  const { idOf } = await alertsOfAcme((url) => {
    if (url.pathname === '/api/conversations.replies') return Response.json({ ok: true, messages: [down] })
    return url.searchParams.get('channel') === 'C0000000002' ? Response.json({ ok: true, messages: [down] }) : null
  })
  assert.equal((await about(idOf(/Shop Store is down/))).history, 'The portal does not read the tool of this alert')
})

test('what the portal does not show cannot be asked about by its number either', async () => {
  const asked: string[] = []
  await alertsOfAcme((url) => {
    asked.push(url.pathname)
    return null
  })
  for (const alert of ['sentry-999', 'datadog-999']) assert.match((await about(alert)).noData, /no longer has this alert/)
  assert.ok(asked.every((path) => !path.includes('999') && path !== '/api/v2/events/search'))
})

test('when Sentry, Datadog or Slack fail, the answer still has the rest', async () => {
  await alertsOfAcme((url) =>
    url.pathname.endsWith('/issues/5501/') || url.pathname === '/api/v2/events/search' ? new Response('', { status: 403 }) : null,
  )
  const error = await about('sentry-5501')
  assert.deepEqual(error.history, { noData: 'The portal cannot read this in Sentry.' })
  assert.deepEqual([error.care, error.thread.replies], ['nobody took it yet', []])
  assert.deepEqual((await about('datadog-8801')).history, { noData: 'The portal cannot read this in Datadog.' })
  assert.deepEqual(logged(), ['The history of an error could not be read', 'The history of a monitor could not be read'])

  forget()
  connect(NOW, (address: string, init?: RequestInit) =>
    address.includes('slack.com') ? new Response('', { status: 500 }) : outside(address, init),
  )
  const alone = await about('sentry-5177')
  assert.equal(alone.history.times.last24Hours, 11)
  assert.match(alone.inSlack.noData, /Slack answered with an error/)
  const now = JSON.parse((sent.at(-1)?.system[1]?.text ?? '').split('\n')[1] as string)
  assert.equal(now.openErrorsInSentry.latest[0].alertInSlack, 'not known, because Slack could not be read')
})

test('every question has the open errors and the monitors that are not well, and who has each one', async () => {
  await alertsOfAcme()
  const { openErrorsInSentry, monitorsOfDatadogThatAreNotWell } = JSON.parse((await portalData(await readOnCall(), [])).now)
  assert.equal(openErrorsInSentry.total, 8)
  assert.deepEqual(
    openErrorsInSentry.latest.slice(0, 3).map(({ name, alertInSlack }: Record<string, string>) => [name, alertInSlack]),
    [
      ['SHOP-WEB-3F', 'nobody took it yet'],
      ['SHOP-ADMIN-21', 'no alert this week'],
      ['STUDIO-8K', 'no alert this week'],
    ],
  )
  assert.deepEqual(
    monitorsOfDatadogThatAreNotWell.map(({ title, state, alertInSlack }: Record<string, string>) => [title, state, alertInSlack]),
    [
      ['Payments take longer than 5 seconds', 'fails', 'the person responsible is on it (👀)'],
      ['studio-export-license keeps failing', 'fails', 'the person responsible is on it (👀)'],
      ['The nightly backup finished', 'has no data, so nobody knows if what it watches is well', 'no alert this week'],
      ['Searches wait in line for more than 2 minutes', 'fails', 'no alert this week'],
    ],
  )
})

test('without a key there is no copilot', async () => {
  assert.equal(hasCopilot(), true)
  vi.stubEnv('ANTHROPIC_API_KEY', '')
  assert.equal(hasCopilot(), false)
  assert.deepEqual(await refusal(await ask()), [404, 'This portal has no copilot.'])
})

test('another website cannot ask, and neither can who did not sign in', async () => {
  for (const site of ['cross-site', 'same-site', 'none', '']) {
    assert.deepEqual(await refusal(await ask(QUESTION, { 'sec-fetch-site': site })), [403, 'Ask from the portal.'])
  }
  for (const proof of ['', 'not.a.proof', signedIn('ada@example.com')['x-goog-iap-jwt-assertion'].slice(0, -4)]) {
    assert.deepEqual(await refusal(await ask(QUESTION, { 'x-goog-iap-jwt-assertion': proof })), [403, 'Sign in to ask.'])
  }
  assert.equal(sent.length, 0)
})

test('what is not a question is refused before anything is read', async () => {
  const turn = { question: 'Who?', answer: 'Ada.' }
  const wrong = [
    'not json',
    '[]',
    {},
    { ...QUESTION, question: '   ' },
    { ...QUESTION, question: 'a'.repeat(MAX_QUESTION + 1) },
    { ...QUESTION, page: 'https://evil.example/' },
    { ...QUESTION, more: true },
    { ...QUESTION, alert: '' },
    { ...QUESTION, alert: 'C0000000002' },
    { ...QUESTION, alert: 'sentry-1/../2' },
    { ...QUESTION, alert: 'uptime-1' },
    { ...QUESTION, alert: 'C0000000002-1.2&limit=9' },
    { ...QUESTION, alert: `C${'0'.repeat(60)}-1.2` },
    { ...QUESTION, earlier: Array(MAX_EARLIER + 1).fill(turn) },
    { ...QUESTION, earlier: [{ ...turn, role: 'system' }] },
  ]
  for (const body of wrong) {
    assert.deepEqual(await refusal(await ask(body)), [400, 'That question could not be read. Try a shorter one.'])
  }
  assert.equal(sent.length, 0)
})

test('each person has a limit in an hour, and it does not count for the others', async () => {
  for (let count = 0; count < QUESTIONS_PER_HOUR; count++) assert.ok(mayAsk('grace@example.com', NOW))
  assert.deepEqual(await refusal(await ask(QUESTION, signedIn('grace@example.com'))), [
    429,
    `That was ${QUESTIONS_PER_HOUR} questions in an hour. Try again later.`,
  ])
  assert.ok(mayAsk('linus@example.com', NOW))
  assert.ok(mayAsk('grace@example.com', NOW + 3_600_000))
})

test('when Claude fails, declines or says nothing, the person is told and the reason stays in the log', async () => {
  answers = [
    () => Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'the secret reason' } }, { status: 400 }),
    () => claudeSays([], 'refusal'),
    () => claudeSays([]),
  ]
  for (let count = 0; count < 3; count++) assert.deepEqual(await refusal(await ask()), [502, 'The copilot could not answer.'])
  assert.deepEqual(logged(), Array(3).fill('The copilot could not answer'))
})

test('an answer that stops in the middle does not pass for a complete one', async () => {
  answers = [() => claudeSays(['The cause is'], 'max_tokens')]
  const response = await ask()
  assert.equal(response.status, 200)
  await assert.rejects(response.text(), /before the end of its answer \(max_tokens\)/)
  assert.deepEqual(logged(), ['The copilot stopped in the middle of an answer'])
})

test('when the person leaves, Claude stops writing', async () => {
  let stopped = false
  answers = [
    () => {
      const first = claudeSays(['Ada is ']).body as ReadableStream<Uint8Array>
      const reader = first.getReader()
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          const { value } = await reader.read()
          // The end never arrives: only the first piece does.
          controller.enqueue(value?.slice(0, new TextDecoder().decode(value).indexOf('event: content_block_stop\ndata: {"type":"content_block_stop","index":1')))
        },
        cancel: () => {
          stopped = true
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    },
  ]
  const reader = ((await ask()).body as ReadableStream<Uint8Array>).getReader()
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'Ada is ')
  await reader.cancel()
  await vi.waitFor(() => assert.ok(stopped))
})

test('what could not be read says so, and an old copy says from when it is', async () => {
  forget()
  const state = await readOnCall()
  const fresh = JSON.parse((await portalData(state, [])).now)
  assert.equal(fresh.products[0].health.services, 'Not checked by the portal')
  assert.equal(fresh.products[0].health.tasks, 'Not checked by the portal')
  assert.equal(fresh.products[0].health.watchedElsewhere, null)
  assert.match(fresh.products[2].health.watchedElsewhere, /Datadog watches them/)
  // The same as in the page: what each repaired one needs, and what became of the others.
  const [shop, studio] = fresh.products
  assert.equal(studio.repairedPullRequests, 'No bot repairs its pull requests')
  const { waitForAPerson, inTheLastDays, latestMerged } = shop.repairedPullRequests.data ?? shop.repairedPullRequests
  assert.deepEqual(waitForAPerson.map(({ needs }: { needs: string }) => needs), [
    'Only needs to be read',
    'Failed: End-to-end tests',
    'Needs to be read. Still running: End-to-end tests',
  ])
  const { steps, byWeek, comparedWithBefore } = shop.howLongChangesTake.readyToProduction
  assert.deepEqual(steps.map(({ waitingFor }: { waitingFor: string }) => waitingFor), ['First approval', 'Another approval', 'Merge', 'Release'])
  assert.match(comparedWithBefore, /^(slower|faster|same)$/)
  assert.match(steps[2].medianInTheWeeksBefore, /h|min/)
  assert.match(byWeek.at(-1).median, /h|days/)
  const { total, approvedOverADayAgo, whatToDo, oldestApproval } = shop.approvedAndStillOpen
  assert.ok(total >= approvedOverADayAgo && approvedOverADayAgo > 0)
  assert.equal(whatToDo.at(-1).action, 'Nothing, the merge queue has it')
  assert.ok(oldestApproval[0].why && oldestApproval[0].approvedSince)
  assert.deepEqual([inTheLastDays.days, inTheLastDays.couldNotRepair, inTheLastDays.repaired - inTheLastDays.merged], [14, 3, 3])
  assert.ok(latestMerged.length > 0 && latestMerged.length <= 8)
  assert.match(latestMerged[0].mergedAt, /^\w{3} \d+ Dec, /)
  assert.deepEqual([latestMerged[0].heldForReview, latestMerged[0].approvedByAPersonAfterTheRepair], [true, true])
  assert.deepEqual([latestMerged[1].heldForReview, latestMerged[1].approvedByAPersonAfterTheRepair], [false, false])

  connect(NOW, (address: string) => (address.includes('slack.com') || address.includes('github.com') ? new Response('', { status: 500 }) : null))
  await refreshScope('status')
  await refreshScope('releases')
  const old = JSON.parse((await portalData(state, ['#77'])).now)
  assert.match(old.otherAlertsInSlack.whyItIsOld, /Slack/)
  assert.equal(old.otherAlertsInSlack.copyFrom, 'Tue 22 Dec, 18:33')
  assert.equal(old.products[0].releases.data.latest.length, 8)
})

/** Forgets every copy, so that the next question reads the world again. */
function forget() {
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
  rmSync('.cache', { recursive: true, force: true })
}

test('a source that never answered has no data, which is not the same as no problems', async () => {
  forget()
  connect(NOW, (address: string) => (/slack\.com|\/actions\//.test(address) ? new Response('', { status: 500 }) : null))
  const { products, otherAlertsInSlack } = JSON.parse((await portalData(await readOnCall(), [])).now)
  assert.match(otherAlertsInSlack.noData, /Slack/)
  assert.match(products[0].releases.noData, /GitHub/)
  assert.ok(products[0].howLongChangesTake.merged > 0)
  assert.equal(products[0].howLongChangesTake.readyToProduction, null)
})

test('what has no measure or no schedule says so, and errors that stopped are not a problem of now', async () => {
  forget()
  connect(NOW, (address: string) => {
    const { host, searchParams } = new URL(address)
    if (host === 'cloudscheduler.googleapis.com') return Response.json({ jobs: [] })
    if (host !== 'monitoring.googleapis.com') return null
    if (!searchParams.get('filter')?.includes('run.googleapis.com')) return Response.json({ timeSeries: [] })
    const point = { interval: { endTime: new Date(NOW - 10 * 3_600_000).toISOString() }, value: { int64Value: '500' } }
    const resource = { labels: { service_name: 'studio-captions-production' } }
    return Response.json({ timeSeries: [{ resource, metric: { labels: { response_code_class: '5xx' } }, points: [point] }] })
  })
  const { products, problemsNow, recoveredInTheLast24Hours } = JSON.parse((await portalData(await readOnCall(), [])).now)
  const studio = products.find((product: { id: string }) => product.id === 'studio')
  assert.deepEqual([studio.health.databases[0].cpu, studio.health.databases[0].disk], [null, null])
  assert.equal(studio.health.tasks[0].runs, 'Only by hand')
  assert.deepEqual(
    recoveredInTheLast24Hours.map((finding: { technicalName: string }) => finding.technicalName),
    ['studio-captions'],
  )
  assert.ok(problemsNow.every((finding: { technicalName: string }) => finding.technicalName !== 'studio-captions'))
})
