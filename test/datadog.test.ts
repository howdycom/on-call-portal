import assert from 'node:assert/strict'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import { PRODUCTS, SETTINGS } from '../src/lib/config.ts'
import type { DatadogSettings } from '../src/lib/settings.ts'
import { DATADOG_NOT_CONNECTED, loadMonitorChanges, loadMonitors } from '../src/lib/sources/datadog.ts'
import { NOW } from './support/fixtures.ts'

const DATADOG = SETTINGS.datadog as DatadogSettings

beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ['Date'] }))
afterEach(() => void vi.useRealTimers())

const HOUR = 3600
const seconds = (hours: number) => NOW / 1000 - hours * HOUR
const iso = (hours: number) => new Date(NOW - hours * HOUR * 1000).toISOString()

const group = (id: number, status: string, over: object = {}) => ({
  monitor_id: id,
  monitor_name: `[Synthetics] [Shop] Monitor ${id}`,
  group: '*',
  status,
  last_triggered_ts: seconds(2),
  last_nodata_ts: 0,
  ...over,
})

/** Datadog with these groups for Shop, and none for the other products. */
function datadogSays(pages: object[][]) {
  const asked: URL[] = []
  connect(NOW, (address: string) => {
    const url = new URL(address)
    asked.push(url)
    const groups = url.searchParams.get('query')?.includes('team:shop')
      ? (pages.at(Number(url.searchParams.get('page'))) ?? [])
      : []
    return Response.json({ groups, metadata: { page_count: pages.length } })
  })
  return asked
}

test('it asks for what is not well in the monitors of each product, without the muted ones', async () => {
  const asked: { url: URL; key: string | undefined }[] = []
  connect(NOW, (address: string, init?: RequestInit) => {
    asked.push({ url: new URL(address), key: (init?.headers as Record<string, string>).authorization })
    return null
  })
  const monitors = await loadMonitors(DATADOG, 'the-token')
  assert.deepEqual(
    asked.map(({ url }) => url.searchParams.get('query')),
    ['shop', 'studio', 'finder'].map(
      (team) => `muted:false group_status:(alert OR warn OR "no data") (team:${team} env:production)`,
    ),
  )
  assert.ok(asked.every(({ url, key }) => url.host === 'api.datadoghq.com' && key === 'Bearer the-token'))
  assert.deepEqual(
    monitors.map(({ key, product, state, parts }) => [key, product, state, parts]),
    [
      ['datadog-8801', 'shop', 'failing', []],
      ['datadog-8802', 'studio', 'failing', []],
      ['datadog-8810', 'studio', 'noData', []],
      ['datadog-8807', 'finder', 'failing', ['queue:prices']],
    ],
  )
  assert.equal(monitors[3]?.url, 'https://app.datadoghq.com/monitors/8807')
})

test('a monitor is as bad as the worst of what it watches, and says which ones are like that since when', async () => {
  datadogSays([
    [
      group(1, 'No Data', { group: 'app:a', last_nodata_ts: seconds(9) }),
      group(1, 'Alert', { group: 'app:b', last_triggered_ts: seconds(5) }),
      group(1, 'Alert', { group: 'app:c', last_triggered_ts: seconds(3) }),
      group(1, 'Alert', { group: 'total', last_triggered_ts: seconds(4) }),
      group(2, 'Warn', { last_triggered_ts: 0 }),
      group(3, 'No Data', { last_nodata_ts: seconds(30) }),
      group(4, 'Skipped'),
    ],
  ])
  const monitors = await loadMonitors(DATADOG, 'token')
  assert.deepEqual(
    monitors.map(({ title, state, parts, since }) => [title, state, parts, since]),
    [
      ['Monitor 1', 'failing', ['app:b', 'app:c'], iso(5)],
      ['Monitor 2', 'warning', [], null],
      ['Monitor 3', 'noData', [], iso(30)],
    ],
  )
})

test('it follows the pages of Datadog, up to a limit', async () => {
  const pages = Array.from({ length: 7 }, (_, page) => [group(page, 'Alert')])
  const asked = datadogSays(pages)
  assert.equal((await loadMonitors(DATADOG, 'token')).length, 5)
  assert.deepEqual(
    asked.filter((url) => url.searchParams.get('query')?.includes('team:shop')).map((url) => url.searchParams.get('page')),
    ['0', '1', '2', '3', '4'],
  )
})

test('a monitor that two products find is shown once, and each site has its own addresses', async () => {
  const hosts = new Set<string>()
  connect(NOW, (address: string) => {
    hosts.add(new URL(address).host)
    return Response.json({ groups: [group(1, 'Alert')], metadata: { page_count: 1 } })
  })
  const monitors = await loadMonitors({ site: 'us5.datadoghq.com' }, 'token')
  assert.deepEqual(
    monitors.map(({ product, url }) => [product, url]),
    [['shop', 'https://us5.datadoghq.com/monitors/1']],
  )
  assert.deepEqual([...hosts], ['api.us5.datadoghq.com'])
})

test('a product without monitors in the configuration is not asked about', async () => {
  const monitorsOf = PRODUCTS.map((product) => product.datadogMonitors)
  try {
    for (const product of PRODUCTS.slice(1)) product.datadogMonitors = null
    const asked = datadogSays([[group(1, 'Alert')]])
    assert.equal((await loadMonitors(DATADOG, 'token')).length, 1)
    assert.equal(asked.length, 1)
  } finally {
    PRODUCTS.forEach((product, index) => void (product.datadogMonitors = monitorsOf[index] as string))
  }
})

test('without a key, or with one that Datadog does not accept, it says why there is nothing', async () => {
  await assert.rejects(loadMonitors(DATADOG, ''), { message: DATADOG_NOT_CONNECTED })
  await assert.rejects(loadMonitorChanges(DATADOG, 'datadog-1', ''), { message: DATADOG_NOT_CONNECTED })
  connect(NOW, () => new Response('', { status: 403 }))
  await assert.rejects(loadMonitors(DATADOG, 'token'), { message: 'The portal cannot read this in Datadog.' })
})

test('the history of a monitor says when it failed and recovered, and which part', async () => {
  let asked: unknown
  const event = (hours: number, status: string | undefined, groups?: string[]) => ({
    attributes: { timestamp: iso(hours), attributes: { status, monitor_groups: groups } },
  })
  connect(NOW, (address: string, init?: RequestInit) => {
    assert.equal(address, 'https://api.datadoghq.com/api/v2/events/search')
    asked = JSON.parse(String(init?.body))
    return Response.json({
      data: [
        event(1, 'ok', ['app:a']),
        event(2, 'warn', ['*']),
        event(3, 'error'),
        event(4, 'info', ['app:a']),
        event(5, undefined),
      ],
    })
  })
  assert.deepEqual(await loadMonitorChanges(DATADOG, 'datadog-77', 'token'), {
    changes: [
      { what: 'recovered', at: iso(1), parts: ['app:a'] },
      { what: 'warned', at: iso(2), parts: [] },
      { what: 'failed', at: iso(3), parts: [] },
    ],
    more: false,
  })
  assert.deepEqual(asked, {
    filter: { query: 'source:alert @monitor.id:77', from: 'now-14d', to: 'now' },
    sort: '-timestamp',
    page: { limit: 1000 },
  })
})

test('the history of a monitor has every page, up to a limit, and says when there are more', async () => {
  const historyOf = async (pages: number) => {
    const asked: (string | undefined)[] = []
    connect(NOW, (_address: string, init?: RequestInit) => {
      const { cursor } = JSON.parse(String(init?.body)).page
      asked.push(cursor)
      const data = Array.from({ length: 100 }, () => ({ attributes: { timestamp: iso(1), attributes: { status: 'error' } } }))
      return Response.json({ data, meta: asked.length < pages ? { page: { after: `page-${asked.length + 1}` } } : {} })
    })
    const { changes, more } = await loadMonitorChanges(DATADOG, 'datadog-77', 'token')
    return { asked, failed: changes.length, more }
  }
  assert.deepEqual(await historyOf(2), { asked: [undefined, 'page-2'], failed: 200, more: false })
  const long = await historyOf(9)
  assert.deepEqual([long.asked.length, long.failed, long.more], [5, 500, true])
})
