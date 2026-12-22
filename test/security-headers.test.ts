import assert from 'node:assert/strict'
import { test } from 'vitest'
import { newNonce, securityHeaders } from '../src/lib/security-headers.ts'

const policyOf = (headers: Record<string, string>) =>
  new Map(
    (headers['content-security-policy'] ?? '').split('; ').map((rule) => {
      const [name = '', ...values] = rule.split(' ')
      return [name, values] as const
    }),
  )

test('no other page can show the portal inside it', () => {
  for (const hosted of [true, false]) {
    const headers = securityHeaders('n', { hosted, development: false })
    assert.deepEqual(policyOf(headers).get('frame-ancestors'), ["'none'"])
    assert.equal(headers['x-frame-options'], 'DENY')
  }
})

test('the browser runs only the scripts of this answer, and loads nothing from elsewhere', () => {
  const policy = policyOf(securityHeaders('abc', { hosted: true, development: false }))
  assert.deepEqual(policy.get('script-src'), ["'self'", "'nonce-abc'", "'strict-dynamic'"])
  assert.deepEqual(policy.get('style-src'), ["'self'", "'nonce-abc'"])
  assert.deepEqual(policy.get('default-src'), ["'none'"])
  assert.ok([...policy.values()].flat().every((source) => source.startsWith("'")))
})

test('what only makes sense in one place stays there', () => {
  const hosted = securityHeaders('n', { hosted: true, development: false })
  const local = securityHeaders('n', { hosted: false, development: false })
  assert.match(hosted['strict-transport-security'] ?? '', /max-age=\d{8}/)
  assert.equal(local['strict-transport-security'], undefined)
  assert.deepEqual(
    [policyOf(hosted).has('upgrade-insecure-requests'), policyOf(local).has('upgrade-insecure-requests')],
    [true, false],
  )
  const changing = policyOf(securityHeaders('n', { hosted: false, development: true }))
  assert.ok(changing.get('script-src')?.includes("'unsafe-eval'"))
  assert.ok(!policyOf(local).get('script-src')?.includes("'unsafe-eval'"))
})

test('each answer has its own nonce', () => {
  const nonces = Array.from({ length: 50 }, newNonce)
  assert.equal(new Set(nonces).size, 50)
  assert.ok(nonces.every((nonce) => Buffer.from(nonce, 'base64').length === 16))
})
