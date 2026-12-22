import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { whoAmI } from '../src/lib/on-call/session.ts'
import { team } from './support/fixtures.ts'

const mocks = vi.hoisted(() => ({ googleAccount: vi.fn(), signedInEmail: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => 'the headers' }))
vi.mock('../src/lib/tokens.ts', () => ({ googleAccount: mocks.googleAccount }))
vi.mock('../src/lib/sign-in.ts', () => ({ signedInEmail: mocks.signedInEmail }))

test('on a computer, the person is the one of its Google Cloud session', async () => {
  mocks.googleAccount.mockResolvedValue('Beto@Acme.test')
  const { email, person } = await whoAmI(team())
  assert.deepEqual([email, person?.id], ['beto@acme.test', 'beto'])
})

test('without a session nobody is recognized, not even a person without an email', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mocks.googleAccount.mockRejectedValue(new Error('no session'))
  assert.deepEqual(await whoAmI(team()), { email: null, person: null })
})

test('hosted, the person is who Google signed in, in the team or not', async () => {
  vi.stubEnv('K_SERVICE', 'on-call-portal')
  mocks.signedInEmail.mockResolvedValue('ana@acme.test')
  assert.equal((await whoAmI(team())).person?.id, 'ana')
  assert.deepEqual(mocks.signedInEmail.mock.calls, [['the headers']])
  mocks.signedInEmail.mockResolvedValue('new@acme.test')
  assert.deepEqual(await whoAmI(team()), { email: 'new@acme.test', person: null })
})
