import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { test, vi } from 'vitest'
import { signedInEmail } from '../src/lib/sign-in.ts'

const AUDIENCE = '/projects/1/locations/here/services/portal'
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const keys = [{ ...publicKey.export({ format: 'jwk' }), kid: 'first' }]

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
const seconds = Math.floor(Date.now() / 1000)
const body = `${encode({ alg: 'ES256', kid: 'first' })}.${encode({
  iss: 'https://cloud.google.com/iap',
  aud: AUDIENCE,
  iat: seconds,
  exp: seconds + 600,
  email: 'someone@example.com',
})}`
const signature = sign('sha256', Buffer.from(body), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
const headers = new Headers({ 'x-goog-iap-jwt-assertion': `${body}.${signature}` })
const together = () => Promise.all([1, 2, 3, 4].map(() => signedInEmail(headers, AUDIENCE)))

test('requests that arrive while the keys of Google load wait for them, and a failure does not lock anybody out', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  let calls = 0
  let works = false
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    calls += 1
    await new Promise((resolve) => setTimeout(resolve, 20))
    return works ? Response.json({ keys }) : new Response('', { status: 503 })
  })

  assert.deepEqual(await together(), [null, null, null, null])
  assert.equal(calls, 1)

  works = true
  assert.deepEqual(await together(), Array(4).fill('someone@example.com'))
  assert.equal(calls, 2)

  assert.deepEqual(await together(), Array(4).fill('someone@example.com'))
  assert.equal(calls, 2)
})

test('a proof that cannot be read lets nobody in', async () => {
  const broken = new Headers({ 'x-goog-iap-jwt-assertion': 'not.a.proof' })
  assert.equal(await signedInEmail(broken, AUDIENCE), null)
})
