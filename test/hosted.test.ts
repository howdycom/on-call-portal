import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, sign, verify } from 'node:crypto'
import { test, vi } from 'vitest'
import { emailOf, signedInEmail, type SigningKey } from '../src/lib/sign-in.ts'
import { changeIn, inBucket } from '../src/lib/on-call/store.ts'
import type { OnCallState } from '../src/lib/on-call/types.ts'
import { appProof, githubToken } from '../src/lib/tokens.ts'
import { answerWeb } from './support/web.ts'

const NOW = Date.parse('2026-12-22T14:00:00Z')
const AUDIENCE = '/projects/1/locations/us-central1/services/on-call-portal'
const google = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const KEYS: SigningKey[] = [{ ...google.publicKey.export({ format: 'jwk' }), kid: 'k1' }]
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const claims = (over: object = {}, now = NOW) => ({
  iss: 'https://cloud.google.com/iap',
  aud: AUDIENCE,
  iat: now / 1000 - 10,
  exp: now / 1000 + 590,
  email: 'Lead@Example.com',
  ...over,
})
const proof = (payload: object, header: object = { alg: 'ES256', kid: 'k1' }, key = google.privateKey) => {
  const content = `${part(header)}.${part(payload)}`
  return `${content}.${sign('sha256', Buffer.from(content), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}

test('only a proof signed by Google, for this portal and in time, says who it is', () => {
  const who = (text: string) => emailOf(text, KEYS, AUDIENCE, NOW)
  assert.equal(who(proof(claims())), 'lead@example.com')
  assert.equal(who(proof(claims(), undefined, stranger.privateKey)), null)
  assert.equal(who(proof(claims({ aud: AUDIENCE.replace('on-call-portal', 'other') }))), null)
  assert.equal(who(proof(claims({ iss: 'https://example.com' }))), null)
  assert.equal(who(proof(claims({ exp: NOW / 1000 - 60 }))), null)
  assert.equal(who(proof(claims({ iat: NOW / 1000 + 60 }))), null)
  assert.equal(who(proof(claims({ email: undefined }))), null)
  assert.equal(who(proof(claims(), { alg: 'ES256', kid: 'k2' })), null)
  const unsigned = `${part({ alg: 'none', kid: 'k1' })}.${part(claims())}`
  const shared = `${part({ alg: 'HS256', kid: 'k1' })}.${part(claims())}`
  for (const text of [
    `${unsigned}.`,
    `${unsigned}.x`,
    `${shared}.${createHmac('sha256', JSON.stringify(KEYS[0])).update(shared).digest('base64url')}`,
    `${proof(claims())}.more`,
    `${part(claims())}`,
    'nonsense',
    '',
  ])
    assert.equal(who(text), null, text.slice(0, 40))
  const [header, , signature] = proof(claims()).split('.')
  assert.equal(who(`${header}.${part(claims({ email: 'other@example.com' }))}.${signature}`), null)
})

test('nobody is let in without a proof, or when the portal does not know its own address', async () => {
  const asked = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ keys: KEYS }))
  const sent = new Headers({ 'x-goog-iap-jwt-assertion': proof(claims({}, Date.now())) })
  assert.equal(await signedInEmail(new Headers(), AUDIENCE), null)
  assert.equal(await signedInEmail(new Headers({ 'x-goog-authenticated-user-email': 'a:lead@example.com' }), AUDIENCE), null)
  assert.equal(await signedInEmail(sent, undefined), null)
  assert.equal(asked.mock.calls.length, 0)
  assert.equal(await signedInEmail(sent, AUDIENCE), 'lead@example.com')
  assert.equal(await signedInEmail(sent, AUDIENCE), 'lead@example.com')
  const unknown = proof(claims({}, Date.now()), { alg: 'ES256', kid: 'k9' })
  assert.equal(await signedInEmail(new Headers({ 'x-goog-iap-jwt-assertion': unknown }), AUDIENCE), null)
  assert.equal(asked.mock.calls.length, 1)
})

const state: OnCallState = {
  version: 3,
  people: [],
  rotations: [],
  confirmed: true,
  covers: [],
  changes: [],
  sent: [],
  seen: {},
  found: {},
  phones: {},
  calls: null,
}

/** A bucket with one file, which refuses a write over an old copy as Cloud Storage does. */
function bucket(first: OnCallState) {
  const saved = { text: JSON.stringify(first), copy: 7, writes: 0 }
  answerWeb(async ({ pathname, searchParams }, init) => {
    if (init.method !== 'POST') return new Response(saved.text, { headers: { 'x-goog-generation': String(saved.copy) } })
    assert.equal(pathname, '/upload/storage/v1/b/somewhere/o')
    if (searchParams.get('ifGenerationMatch') !== String(saved.copy)) return new Response('old copy', { status: 412 })
    Object.assign(saved, { text: String(init.body), copy: saved.copy + 1, writes: saved.writes + 1 })
    return Response.json({})
  })
  return saved
}
const place = inBucket('somewhere', async () => 'token')

test('a change in the bucket is made on the last copy, whoever wrote it', async () => {
  const saved = bucket(state)
  let interrupted = false
  const next = await changeIn(place, null, (current) => {
    if (!interrupted) {
      interrupted = true
      Object.assign(saved, { text: JSON.stringify({ ...state, seen: { other: '5' } }), copy: 8 })
    }
    return { ...current, seen: { ...current.seen, mine: '9' } }
  })
  assert.deepEqual([next.seen, saved.writes], [{ other: '5', mine: '9' }, 1])
  assert.deepEqual((await place.read()).state.seen, { other: '5', mine: '9' })
})

test('an edit made on an old copy of the page is refused, and a bucket that fails never looks empty', async () => {
  const saved = bucket(state)
  await assert.rejects(
    changeIn(place, 2, (current) => current),
    /Somebody changed the schedule/,
  )
  assert.equal(saved.writes, 0)
  vi.restoreAllMocks()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('no', { status: 403 }))
  await assert.rejects(place.read(), /could not be read/)
})

test('a new bucket has nobody yet, and its first change does not write over one that arrived before', async () => {
  const asked: (string | null)[] = []
  answerWeb(async ({ searchParams }, init) => {
    if (init.method !== 'POST') return new Response('Not found', { status: 404 })
    asked.push(searchParams.get('ifGenerationMatch'))
    return Response.json({})
  })
  assert.deepEqual((await place.read()).state.people, [])
  await changeIn(place, 0, (current) => ({ ...current, version: 1 }))
  assert.deepEqual(asked, ['0'])
})

test('the portal reads GitHub as an App, asks only to read, and keeps the token while it lasts', async () => {
  const app = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privateKey = app.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  const [header, payload, signature] = appProof('42', privateKey, NOW).split('.') as [string, string, string]
  assert.ok(verify('sha256', Buffer.from(`${header}.${payload}`), app.publicKey, Buffer.from(signature, 'base64url')))
  const { iss, iat, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { iss: string; iat: number; exp: number }
  assert.deepEqual([iss, iat < NOW / 1000, exp - iat <= 600], ['42', true, true])

  const calls: { path: string; body: unknown }[] = []
  answerWeb(async ({ pathname }, init) => {
    calls.push({ path: pathname, body: init.body ? JSON.parse(String(init.body)) : null })
    return pathname.endsWith('/installation')
      ? Response.json({ id: 9 })
      : Response.json({ token: 'short', expires_at: new Date(Date.now() + 3_600_000).toISOString() })
  })
  Object.assign(process.env, { GITHUB_APP_ID: '42', GITHUB_APP_PRIVATE_KEY: privateKey })
  try {
    assert.deepEqual(await Promise.all([githubToken(), githubToken()]), ['short', 'short'])
  } finally {
    delete process.env.GITHUB_APP_ID
    delete process.env.GITHUB_APP_PRIVATE_KEY
  }
  assert.deepEqual(
    calls.map(({ path }) => path),
    ['/repos/acme/shop/installation', '/app/installations/9/access_tokens'],
  )
  const { permissions } = calls[1]?.body as { permissions: Record<string, string> }
  assert.deepEqual([...new Set(Object.values(permissions))], ['read'])
})
