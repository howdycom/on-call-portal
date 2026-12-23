// @vitest-environment jsdom
import { asRequest, AUDIENCE, signedIn, signInKeys } from './support/request.ts'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { queryByRole } from '@testing-library/dom'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { schedule } from '../demo/company.mjs'
import { connect } from '../demo/network.mjs'
import HomePage from '../src/app/page.tsx'
import { search, serve, under, wordsOf } from './support/pages.tsx'

/** The real page over the real sources, with Acme of the demo outside. */
const NOW = Date.parse('2026-12-22T21:33:38Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  vi.stubEnv('GITHUB_TOKEN', 'token')
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
  vi.stubEnv('K_SERVICE', 'on-call-portal')
  vi.stubEnv('IAP_AUDIENCE', AUDIENCE)
  mkdirSync('data', { recursive: true })
  writeFileSync('data/on-call.json', JSON.stringify(schedule('2026-12-21')))
  connect(NOW, (address: string) =>
    address.startsWith('http://metadata.google.internal/')
      ? Response.json({ access_token: 'token', expires_in: 3600 })
      : signInKeys(address),
  )
})
afterEach(() => void vi.useRealTimers())

test('the state of each product goes to what it is about, and nowhere when all is well', async () => {
  const page = await asRequest(signedIn('ada@example.com'), 'render', () => HomePage(search())).result.then(serve)
  const badge = (product: string) => queryByRole(under(page, product), 'link', { name: /go to it$/ })
  const goesTo = (product: string) => page.querySelector(badge(product)?.getAttribute('href') as string)

  assert.equal(wordsOf(badge('Studio')), 'Problem in Studio: go to it')
  assert.equal(goesTo('Studio')?.closest('section'), under(page, 'Needs attention'))
  assert.match(wordsOf(goesTo('Studio')), /^Problem: The export license check keeps failing/)
  assert.equal(wordsOf(badge('Shop')), 'Partly checked in Shop: go to it')
  assert.equal(goesTo('Shop')?.closest('section'), under(page, 'Not checked'))
  assert.match(wordsOf(goesTo('Shop')), /^Shop: /)
  assert.ok(!badge('Finder'))
  assert.match(wordsOf(under(page, 'Finder')), /No problems found/)
  const ids = [...page.querySelectorAll('[id]')].map((element) => element.id)
  assert.equal(new Set(ids).size, ids.length)
})
