// @vitest-environment jsdom
import { asRequest, AUDIENCE, signedIn, signInKeys } from './support/request.ts'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { getAllByRole, queryByRole } from '@testing-library/dom'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { schedule } from '../demo/company.mjs'
import { connect } from '../demo/network.mjs'
import HealthPage from '../src/app/health/page.tsx'
import OnCallPage from '../src/app/on-call/page.tsx'
import HomePage from '../src/app/page.tsx'
import { productOf } from '../src/lib/config.ts'
import { search, serve, under, wordsOf } from './support/pages.tsx'

/** Acme of the demo, but Datadog and Sentry watch the services and the workers of Shop, which are not in Google Cloud. */
const NOW = Date.parse('2026-12-22T21:33:38Z')
const NOTE = productOf('shop').watchedElsewhere as string

vi.hoisted(async () => {
  const { readFileSync, writeFileSync: write } = await import('node:fs')
  const settings = JSON.parse(readFileSync(`${import.meta.dirname}/../config/example.json`, 'utf8'))
  const { missing: _missing, ...shop } = settings.products[0]
  settings.products[0] = { ...shop, watchedElsewhere: 'Datadog and Sentry watch the services and workers of Shop.' }
  write('watched-elsewhere.json', JSON.stringify(settings))
  process.env.PORTAL_CONFIG = `${process.cwd()}/watched-elsewhere.json`
})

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

const open = (page: () => Promise<React.ReactNode>) => asRequest(signedIn('ada@example.com'), 'render', page).result.then(serve)

test('a product that something else watches has nothing left out in Home and On call', async () => {
  const home = await open(() => HomePage(search()))
  const shop = under(home, 'Shop')
  assert.match(wordsOf(shop), /No problems found.*It is up, and nothing is failing\./)
  assert.doesNotMatch(wordsOf(shop), /not checked/)
  assert.ok(!queryByRole(home, 'heading', { name: 'Not checked' }))
  assert.ok(!wordsOf(home).includes(NOTE))
  assert.doesNotMatch(wordsOf(await open(() => OnCallPage())), /Shop, not checked/)
})

test('Health says once what watches it, and leaves out the part with nothing to show', async () => {
  const page = await open(() => HealthPage(search({ product: 'shop' })))
  assert.deepEqual(getAllByRole(page, 'heading', { level: 2 }).map(wordsOf), ['Health checks', 'Services', 'Databases'])
  assert.ok(wordsOf(under(page, 'Services')).includes(NOTE))
  assert.equal(wordsOf(page).split(NOTE).length, 2)
  assert.doesNotMatch(wordsOf(page), /No data/)
})
