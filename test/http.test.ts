import assert from 'node:assert/strict'
import { test } from 'vitest'
import { describeFailure, HttpError, mapLimit, request, requestBytes } from '../src/lib/http.ts'
import { answerWeb } from './support/web.ts'

test('a request carries the token and its body, and gives back the answer', async () => {
  const seen: { method?: string; headers: Headers; body: unknown }[] = []
  answerWeb((_url, { method, headers, body }) => {
    seen.push({ method, headers: new Headers(headers), body })
    return Response.json({ fine: true })
  })
  assert.deepEqual(await request('GitHub', 'https://api.test/a', { token: 'secret' }), { fine: true })
  assert.deepEqual(await request('GitHub', 'https://api.test/a', { token: 'secret', method: 'POST', body: { a: 1 } }), {
    fine: true,
  })
  assert.deepEqual(
    seen.map(({ method, headers, body }) => [method, headers.get('authorization'), headers.get('content-type'), body]),
    [
      ['GET', 'Bearer secret', null, undefined],
      ['POST', 'Bearer secret', 'application/json', '{"a":1}'],
    ],
  )
})

test('a file comes back as it is', async () => {
  answerWeb(() => new Response(new Uint8Array([1, 2, 3])))
  assert.deepEqual([...(await requestBytes('GitHub', 'https://api.test/zip', { token: 'secret' }))], [1, 2, 3])
})

test('a service that does not answer and one that refuses are told apart', async () => {
  answerWeb(() => {
    throw new TypeError('fetch failed')
  })
  await assert.rejects(request('Slack', 'https://api.test/a', { token: 'secret' }), {
    message: 'Slack did not answer. The portal will try again.',
  })
  answerWeb(() => new Response('x'.repeat(500), { status: 503 }))
  await assert.rejects(request('Slack', 'https://api.test/a', { token: 'secret' }), (error) => {
    assert.ok(error instanceof HttpError)
    assert.deepEqual([error.status, String(error.cause).length], [503, 160])
    assert.equal(error.message, 'Slack answered with an error (503). The portal will try again.')
    return true
  })
})

test('a session that ended says how to start another, on a computer only', () => {
  assert.equal(describeFailure('GitHub', 401, false), 'The GitHub session is not valid. Run "gh auth login".')
  // The others have a key of their own, also on a computer.
  assert.equal(describeFailure('Sentry', 401, false), 'Sentry does not accept the access of the portal.')
  assert.equal(describeFailure('Sentry', 403, false), 'The portal cannot read this in Sentry.')
  assert.equal(describeFailure('GitHub', 401, true), 'GitHub does not accept the access of the portal.')
  assert.equal(describeFailure('GitHub', 404, false), 'Your GitHub account cannot read this.')
  assert.equal(describeFailure('GitHub', 403, true), 'The portal cannot read this in GitHub.')
  assert.equal(describeFailure('GitHub', 429), 'GitHub is limiting how often it can be asked. The portal will try again.')
})

test('work goes out a few at a time and comes back in order', async () => {
  let running = 0
  let most = 0
  const results = await mapLimit([5, 1, 3, 2], 2, async (item) => {
    most = Math.max(most, ++running)
    await new Promise((resolve) => setTimeout(resolve, item))
    running -= 1
    return item * 10
  })
  assert.deepEqual([results, most], [[50, 10, 30, 20], 2])
  assert.deepEqual(await mapLimit([], 2, async (item) => item), [])
})
