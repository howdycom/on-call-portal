import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { test, vi } from 'vitest'
import { proxy } from '../src/proxy.ts'

const signedIn = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/sign-in.ts', () => ({ signedInEmail: signedIn }))

const ask = (host?: string) => proxy(new NextRequest('https://portal.test/', { headers: host ? { host } : {} }))

test('on a computer, only that computer may read the portal', async () => {
  for (const host of ['localhost:4310', '127.0.0.1']) assert.equal((await ask(host)).status, 200, host)
  for (const host of ['portal.test', '192.168.0.4:4310', undefined]) {
    const answer = await ask(host)
    assert.deepEqual([answer.status, await answer.text()], [403, 'Not available'])
  }
})

test('hosted, only who Google signed in gets an answer', async () => {
  vi.stubEnv('K_SERVICE', 'on-call-portal')
  signedIn.mockResolvedValue('ana@acme.test')
  const answer = await ask('portal.test')
  assert.equal(answer.status, 200)
  assert.match(answer.headers.get('strict-transport-security') ?? '', /max-age/)
  signedIn.mockResolvedValue(null)
  assert.equal((await ask('localhost')).status, 403)
})

test('every answer carries the protections, and Next gets the nonce of its scripts', async () => {
  const allowed = await ask('localhost')
  const policy = allowed.headers.get('content-security-policy') ?? ''
  assert.match(policy, /script-src 'self' 'nonce-[^']+'/)
  assert.equal(allowed.headers.get('x-middleware-request-content-security-policy'), policy)
  const refused = await ask('portal.test')
  assert.equal(refused.headers.get('x-frame-options'), 'DENY')
  assert.notEqual(refused.headers.get('content-security-policy'), policy)
})
