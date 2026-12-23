import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import { PRODUCTS } from '../src/lib/config.ts'
import { loadOverview } from '../src/lib/overview.ts'
import { broken, endpoint, health, NOW, ok, releaseInfo, service, stage } from './support/fixtures.ts'

vi.mock('../src/lib/data.ts', () => ({
  getAlerts: async () => ok([]),
  getHealth: async (id: string) => {
    if (id === 'studio') {
      const recovered = service({}, [[1000, 40], ...Array.from({ length: 5 }, (): [number, number] => [100, 0])])
      return health({ services: ok([recovered]), databases: broken('No access') })
    }
    return health({ endpoints: ok([endpoint({ product: 'shop', name: 'API', up: id !== 'shop' })]) })
  },
  getReleases: async (id: string) => (id === 'studio' ? broken('No access') : ok(releaseInfo())),
  getStage: async () => ok(stage()),
}))

test('every page about production shares one view of it', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.stubEnv('GITHUB_TOKEN', 'token')
  connect(NOW)
  const overview = await loadOverview(PRODUCTS)
  assert.deepEqual(
    overview.results.map(({ product, state }) => [product.id, state]),
    [
      ['shop', 'problem'],
      ['studio', 'unknown'],
      ['finder', 'clear'],
    ],
  )
  assert.deepEqual(
    overview.open.map((finding) => finding.title),
    ['API is not answering'],
  )
  assert.deepEqual(
    overview.recovered.map((finding) => finding.title),
    ['The Studio site stopped returning errors'],
  )
  assert.deepEqual(
    overview.gaps.map(({ product, source }) => [product, source]),
    [
      ['studio', 'databases, releases'],
      ['shop', 'server errors and workers'],
    ],
  )
  assert.deepEqual([overview.now, overview.fresh], [NOW, { at: NOW - 60_000, read: true, stale: [] }])
})
