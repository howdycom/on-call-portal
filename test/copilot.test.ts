import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { schedule } from '../demo/company.mjs'
import { connect } from '../demo/network.mjs'
import { POST } from '../src/app/api/copilot/route.ts'
import { portalData } from '../src/lib/copilot/data.ts'
import { MAX_EARLIER, MAX_QUESTION } from '../src/lib/copilot/limits.ts'
import { hasCopilot, mayAsk, QUESTIONS_PER_HOUR } from '../src/lib/copilot/question.ts'
import { refreshScope } from '../src/lib/data.ts'
import { readOnCall } from '../src/lib/on-call/store.ts'
import { claudeSays } from './support/claude.ts'

/**
 * The real route, over the real sources of the portal. Only what is outside is made up: Acme, as in the demo, the sign-in of
 * Google and the API of Claude.
 */
const NOW = Date.parse('2026-12-22T21:33:38Z')
const AUDIENCE = '/projects/1/locations/here/services/portal'
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

function signedIn(email: string) {
  const seconds = NOW / 1000
  const claims = { iss: 'https://cloud.google.com/iap', aud: AUDIENCE, iat: seconds, exp: seconds + 600, email }
  const body = `${encode({ alg: 'ES256', kid: 'one' })}.${encode(claims)}`
  const signature = sign('sha256', Buffer.from(body), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return { 'x-goog-iap-jwt-assertion': `${body}.${signature.toString('base64url')}` }
}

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
  if (address.startsWith('https://www.gstatic.com/iap/')) {
    return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'one' }] })
  }
  if (address.startsWith('http://metadata.google.internal/')) return Response.json({ access_token: 'token', expires_in: 3600 })
  return null
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.stubEnv('ANTHROPIC_API_KEY', 'a-key')
  vi.stubEnv('GITHUB_TOKEN', 'token')
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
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
  const [rules, data, pulls] = system.map((block) => block.text) as [string, string, string]
  assert.match(rules, /Never compare, rank or measure people/)
  assert.match(rules, /<guide>/)
  assert.match(data, /The export license check keeps failing/)
  assert.match(pulls, /It is in release #4821\. Release #4821 needs an approval/)
  assert.deepEqual(system.map((block) => Boolean(block.cache_control)), [true, true, false])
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
  const state = await readOnCall()
  const fresh = JSON.parse((await portalData(state, [])).now)
  assert.equal(fresh.products[0].health.services, 'Not checked by the portal')
  assert.equal(fresh.products[0].health.tasks, 'Not checked by the portal')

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
  assert.equal(products[0].howLongChangesTake.mergedToProduction, null)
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
