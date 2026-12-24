import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import type { ReleaseInfo, ReleaseStage } from '../src/lib/types.ts'

const source = vi.hoisted(() => {
  const names = ['Endpoints', 'Services', 'Tasks', 'Databases', 'Releases', 'Stage', 'MergedPulls', 'OpenPulls', 'Alerts'] as const
  return {
    ...(Object.fromEntries(names.map((name) => [name, vi.fn()])) as Record<(typeof names)[number], ReturnType<typeof vi.fn>>),
    lookUp: vi.fn(),
  }
})

vi.mock('../src/lib/sources/gcp.ts', () => ({
  loadEndpoints: source.Endpoints,
  loadServices: source.Services,
  loadTasks: source.Tasks,
  loadDatabases: source.Databases,
}))
vi.mock('../src/lib/sources/github.ts', () => ({
  loadMergedPulls: source.MergedPulls,
  loadOpenPulls: source.OpenPulls,
  loadReleases: source.Releases,
}))
vi.mock('../src/lib/sources/pull-lookup.ts', () => ({ lookUpPull: source.lookUp }))
vi.mock('../src/lib/sources/slack.ts', () => ({ loadAlerts: source.Alerts }))
vi.mock('../src/lib/sources/stages.ts', () => ({ loadStage: source.Stage }))

import { findPull, getHealth, getServices, refreshScope, warmUp, type Scope } from '../src/lib/data.ts'
import { githubQueue } from './support/queue.ts'

const ALL = ['finder', 'shop', 'studio']

beforeEach(async () => {
  await rm('.cache', { recursive: true, force: true })
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
  for (const [name, load] of Object.entries(source)) load.mockReset().mockImplementation(async (id = 'all') => `${name} of ${id}`)
})

/** What was loaded, and for which products, by name: they load at the same time, so their order means nothing. */
const asked = () =>
  Object.fromEntries(
    Object.entries(source).flatMap(([name, load]) =>
      load.mock.calls.length > 0 ? [[name, load.mock.calls.map(([id]) => (id as string | undefined) ?? 'all').sort()]] : [],
    ),
  )

test('each product has its own copy of each source', async () => {
  const [shop, studio] = await Promise.all([getHealth('shop'), getHealth('studio')])
  const told = (health: typeof shop) => Object.values(health).map((part) => (part.state === 'ok' ? part.data : part.error))
  assert.deepEqual(told(shop), ['Endpoints of shop', 'Services of shop', 'Tasks of shop', 'Databases of shop'])
  assert.deepEqual(told(studio), ['Endpoints of studio', 'Services of studio', 'Tasks of studio', 'Databases of studio'])
  await getServices('shop')
  assert.deepEqual(asked().Services, ['shop', 'studio'])
})

test('Refresh loads again only what its page shows', async () => {
  const github = githubQueue({})
  vi.stubEnv('GITHUB_TOKEN', 'token')
  connect(Date.now(), github.answer)
  const expected: Record<Scope, string[]> = {
    status: ['Endpoints', 'Services', 'Tasks', 'Databases', 'Releases', 'Stage', 'Alerts'],
    releases: ['Releases', 'Stage'],
    health: ['Endpoints', 'Services', 'Tasks', 'Databases'],
    pulls: ['Releases', 'Stage', 'MergedPulls', 'OpenPulls'],
  }
  for (const [scope, names] of Object.entries(expected)) {
    for (const load of Object.values(source)) load.mockClear()
    await refreshScope(scope as Scope)
    assert.deepEqual(asked(), Object.fromEntries(names.map((name) => [name, name === 'Alerts' ? ['all'] : ALL])), scope)
    // Of the three products, two have a merge queue, and in one of them a bot repairs: the open ones, the closed ones
    // and the ones that it could not repair.
    assert.equal(github.asked.splice(0).length, scope === 'pulls' ? 5 : 0, scope)
  }
})

test('the portal loads everything when it starts', async () => {
  const github = githubQueue({})
  vi.stubEnv('GITHUB_TOKEN', 'token')
  connect(Date.now(), github.answer)
  await warmUp()
  assert.equal(github.asked.length, 5)
  const { Alerts, ...others } = asked()
  assert.deepEqual(Alerts, ['all'])
  assert.deepEqual(Object.keys(others).length, 8)
  for (const [name, products] of Object.entries(others)) assert.deepEqual(products, ALL, name)
})

test('a pull request is looked up with the releases of its product, or without them when they could not be read', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const releases = { product: 'shop' } as ReleaseInfo
  const stage = { badge: 'Deploying' } as ReleaseStage
  source.Releases.mockImplementation(async (id: string) => (id === 'shop' ? releases : Promise.reject(new Error('down'))))
  source.Stage.mockImplementation(async (id: string) => (id === 'shop' ? stage : Promise.reject(new Error('down'))))
  source.lookUp.mockResolvedValue(null)
  const answer = await findPull('shop', 12)
  assert.deepEqual([answer.state, answer.state === 'ok' && answer.data], ['ok', null])
  await findPull('studio', 12)
  assert.deepEqual(source.lookUp.mock.calls, [
    ['shop', 12, releases, stage],
    ['studio', 12, null, null],
  ])
})
