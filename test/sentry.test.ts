import assert from 'node:assert/strict'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import { SETTINGS } from '../src/lib/config.ts'
import type { SentrySettings } from '../src/lib/settings.ts'
import { loadError, loadErrors, SENTRY_NOT_CONNECTED } from '../src/lib/sources/sentry.ts'
import { NOW } from './support/fixtures.ts'

const SENTRY = SETTINGS.sentry as SentrySettings

beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }))
afterEach(() => void vi.useRealTimers())

const issue = (id: string, over: object = {}) => ({
  id,
  shortId: `SHOP-WEB-${id}`,
  title: 'TypeError: The cart is empty',
  culprit: '/cart',
  substatus: 'ongoing',
  permalink: `https://acme.sentry.io/issues/${id}/`,
  project: { slug: 'shop-web' },
  count: '3',
  userCount: 2,
  firstSeen: '2026-12-01T00:00:00Z',
  lastSeen: '2026-12-22T10:00:00Z',
  stats: {
    '14d': [
      [1, 1],
      [2, 2],
    ],
  },
  ...over,
})

/** Sentry with one answer for each period, and what it was asked. */
function sentrySays(answer: (url: URL, period: string | null) => Response) {
  const asked: URL[] = []
  connect(NOW, (address: string) => {
    const url = new URL(address)
    asked.push(url)
    return answer(url, url.searchParams.get('groupStatsPeriod'))
  })
  return asked
}

test('it asks for the open errors of production in the projects of the configuration, and the last 24 hours apart', async () => {
  const headers: unknown[] = []
  const asked: URL[] = []
  connect(NOW, (address: string, init?: RequestInit) => {
    asked.push(new URL(address))
    headers.push((init?.headers as Record<string, string>).authorization)
    return null
  })
  const errors = await loadErrors(SENTRY, 'the-token')
  assert.deepEqual(
    asked.map((url) => url.searchParams.get('statsPeriod')),
    ['14d', '24h'],
  )
  for (const url of asked) {
    assert.equal(`${url.origin}${url.pathname}`, 'https://sentry.io/api/0/organizations/acme/issues/')
    assert.equal(url.searchParams.get('query'), 'is:unresolved level:[error,fatal]')
    assert.equal(url.searchParams.get('environment'), 'production')
    assert.deepEqual(url.searchParams.getAll('project'), ['shop-web', 'shop-admin', 'studio', 'finder'])
  }
  assert.deepEqual(headers, ['Bearer the-token', 'Bearer the-token'])
  const [known, back, growing] = ['sentry-5312', 'sentry-5177', 'sentry-5420'].map((key) =>
    errors.find((error) => error.key === key),
  )
  assert.deepEqual(
    [known?.product, known?.name, known?.title, known?.place, known?.state, known?.last24Hours, known?.total, known?.people],
    ['shop', 'SHOP-ADMIN-21', 'The order list draws itself again without end', '/orders/:id/edit', 'known', 47, 428, 4],
  )
  assert.deepEqual(known?.days.slice(-3), [26, 34, 31])
  assert.deepEqual([back?.state, growing?.state], ['back', 'growing'])
})

test('an error without a kind is called by its message, and not by the name of a function', async () => {
  const about = (metadata: object | null) => {
    sentrySays(() => Response.json([issue('1', { title: 'ServerResponse.?', metadata })]))
    return loadErrors(SENTRY, 'the-token').then(([error]) => error?.title)
  }
  assert.equal(await about({ type: null, value: 'HTTP 500 POST /api/orders from ada@example.com' }), 'HTTP 500 POST /api/orders from …')
  assert.equal(await about({ type: 'Error', value: 'HTTP 500 GET /api/orders', synthetic: true }), 'HTTP 500 GET /api/orders')
  assert.equal(await about({ type: 'HttpError', value: 'HTTP 500' }), 'ServerResponse.?')
  assert.equal(await about({ value: '' }), 'ServerResponse.?')
  assert.equal(await about(null), 'ServerResponse.?')
})

test('what is private in the text of an error does not get in', async () => {
  sentrySays(() =>
    Response.json([
      issue('1', { title: 'Error: No account for ada@example.com in "Acme Bank"', culprit: 'GET https://client.example/a?id=1' }),
    ]),
  )
  const [error] = await loadErrors(SENTRY, 'token')
  assert.deepEqual([error?.title, error?.place], ['No account for … in …', 'GET …'])
})

test('what Sentry leaves out does not break it, and an error of another project is not shown', async () => {
  const asked = sentrySays((_url, period) =>
    Response.json(
      period === '14d'
        ? [issue('1', { culprit: null, substatus: null, stats: undefined }), issue('2', { project: { slug: 'other' } })]
        : [],
    ),
  )
  const errors = await loadErrors({ ...SENTRY, environment: null }, 'token')
  assert.equal(errors.length, 1)
  assert.deepEqual(
    { ...errors[0] },
    {
      key: 'sentry-1',
      product: 'shop',
      name: 'SHOP-WEB-1',
      title: 'The cart is empty',
      place: null,
      state: 'known',
      firstSeen: '2026-12-01T00:00:00Z',
      lastSeen: '2026-12-22T10:00:00Z',
      total: 3,
      days: [],
      last24Hours: 0,
      people: 2,
      url: 'https://acme.sentry.io/issues/1/',
    },
  )
  assert.ok(asked.every((url) => !url.searchParams.has('environment')))
})

test('where an error happens never says which client it was', async () => {
  const id = '3f2b8c1e-9d47-4a56-8e0b-7c1d2f3a4b5c'
  const places = {
    [`/customers/${id}/invoices`]: '/customers/…/invoices',
    [`GET /customers/${id.toUpperCase()}`]: 'GET /customers/…',
    'api/v2/customers/48213/invoices/7': 'api/v2/customers/…/invoices/…',
    '/customers/acct_9fK2/orders?email=lee%40client.example&page=2': '/customers/…/orders',
    '/customers/lee@client.example/orders': '/customers/…/orders',
    '/customers/[id]/invoices': '/customers/[id]/invoices',
    '/POST%20/api/customers/Lee%20Smith': '/POST%20/api/customers/…',
    '?(app/checkout/page)': '?(app/checkout/page)',
  }
  sentrySays((_url, period) =>
    Response.json(
      period === '14d'
        ? Object.keys(places).map((culprit, index) =>
            issue(String(index), { culprit, title: `Error: HTTP 500 POST /customers/${id}/invoices` }),
          )
        : [],
    ),
  )
  const errors = await loadErrors(SENTRY, 'token')
  assert.deepEqual(
    errors.map(({ place }) => place),
    Object.values(places),
  )
  assert.ok(errors.every(({ title }) => title === 'HTTP 500 POST /customers/…/invoices'))
})

test('it follows the pages of Sentry, up to a limit', async () => {
  let page = 0
  const link = (results: boolean) =>
    `<https://sentry.io/a>; rel="previous"; results="false"; cursor="0:0:1", <https://sentry.io/b>; rel="next"; results="${results}"; cursor="0:${page}:0"`
  const asked = sentrySays((_url, period) => {
    if (period === '24h') return Response.json([], { headers: { link: link(false) } })
    page += 1
    return Response.json([issue(String(page))], { headers: { link: link(true) } })
  })
  const errors = await loadErrors(SENTRY, 'token')
  assert.deepEqual(
    errors.map(({ key }) => key),
    ['sentry-1', 'sentry-2', 'sentry-3'],
  )
  assert.deepEqual(
    asked.filter((url) => url.searchParams.get('statsPeriod') === '14d').map((url) => url.searchParams.get('cursor')),
    [null, '0:1:0', '0:2:0'],
  )
})

test('without a key, or with one that Sentry does not accept, it says why there is nothing', async () => {
  await assert.rejects(loadErrors(SENTRY, ''), { message: SENTRY_NOT_CONNECTED })
  await assert.rejects(loadError(SENTRY, 'sentry-1', 'shop', ''), { message: SENTRY_NOT_CONNECTED })
  for (const [status, message] of [
    [401, 'Sentry does not accept the access of the portal.'],
    [403, 'The portal cannot read this in Sentry.'],
    [429, 'Sentry is limiting how often it can be asked. The portal will try again.'],
  ] as const) {
    sentrySays(() => new Response('', { status }))
    await assert.rejects(loadErrors(SENTRY, 'token'), { message })
  }
})

test('one error comes with its history, without what people wrote or who did what', async () => {
  const asked = sentrySays(() =>
    Response.json({
      ...issue('7', {
        stats: {
          // The hour that is over 24 hours ago, 23 more, and this one.
          '24h': Array.from({ length: 25 }, (_, hour) => [hour, hour === 0 ? 100 : hour === 24 ? 8 : 1]),
          '30d': Array.from({ length: 30 }, (_, day) => [day, day]),
        },
      }),
      status: 'resolved',
      firstRelease: { shortVersion: 'shop@1.2.0' },
      lastRelease: null,
      activity: [
        { type: 'note', dateCreated: '2026-12-21T00:00:00Z', data: { text: 'The client is Acme Bank' }, user: { name: 'Ada' } },
        { type: 'set_resolved_in_release', dateCreated: '2026-12-20T00:00:00Z', user: { name: 'Ada' } },
        { type: 'set_regression', dateCreated: '2026-12-19T00:00:00Z' },
      ],
    }),
  )
  const error = await loadError(SENTRY, 'sentry-7', 'shop', 'token')
  assert.equal(asked[0]?.href, 'https://sentry.io/api/0/organizations/acme/issues/7/?environment=production')
  assert.deepEqual([error.status, error.firstRelease, error.lastRelease, error.last24Hours], ['resolved', 'shop@1.2.0', null, 31])
  assert.deepEqual(
    error.days,
    Array.from({ length: 14 }, (_, day) => day + 16),
  )
  assert.deepEqual(error.changes, [
    { what: 'resolved', at: '2026-12-20T00:00:00Z' },
    { what: 'came back', at: '2026-12-19T00:00:00Z' },
  ])
  assert.doesNotMatch(JSON.stringify(error), /Ada|Bank/)

  sentrySays((url) => {
    assert.equal(url.search, '')
    return Response.json({
      ...issue('8'),
      status: 'unresolved',
      firstRelease: null,
      lastRelease: { shortVersion: 'shop@2' },
      activity: [],
    })
  })
  const other = await loadError({ ...SENTRY, environment: null }, 'sentry-8', 'shop', 'token')
  assert.deepEqual([other.firstRelease, other.lastRelease, other.changes], [null, 'shop@2', []])
})
