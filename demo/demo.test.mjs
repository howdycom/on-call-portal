import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { schedule } from './company.mjs'
import { install, worldAt } from './network.mjs'

// The real sources read the made-up company, from an empty folder, so a new request that the demo cannot answer fails here.
const before = process.cwd()
const folder = mkdtempSync(path.join(tmpdir(), 'it-portal-demo-test-'))
for (const name of ['K_SERVICE', 'GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY']) delete process.env[name]
process.env.PORTAL_CONFIG = path.resolve(import.meta.dirname, '../config/example.json')
process.env.GITHUB_TOKEN = 'demo'
process.chdir(folder)
install()
after(() => {
  process.chdir(before)
  rmSync(folder, { recursive: true, force: true })
})

const { PRODUCTS } = await import('../src/lib/config.ts')
const github = await import('../src/lib/sources/github.ts')
const google = await import('../src/lib/sources/gcp.ts')
const { loadStage } = await import('../src/lib/sources/stages.ts')
const { lookUpPull } = await import('../src/lib/sources/pull-lookup.ts')
const { loadAlerts } = await import('../src/lib/sources/slack.ts')
const { googleAccount } = await import('../src/lib/tokens.ts')

test('every product has releases, open and merged pull requests, and a stage', async () => {
  const stages = {}
  for (const { id } of PRODUCTS) {
    const [releases, open, merged, stage] = await Promise.all([
      github.loadReleases(id),
      github.loadOpenPulls(id),
      github.loadMergedPulls(id),
      loadStage(id),
    ])
    assert.ok(releases.releases.length > 10, id)
    assert.ok(open.length > 0 && merged.length > 20, id)
    stages[id] = stage.badge
    const newest = merged.toSorted((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))
    const answer = await lookUpPull(id, newest.at(-1).number, releases, stage)
    assert.equal(answer.state, 'live', id)
  }
  assert.deepEqual(stages, { shop: 'Needs approval', studio: 'Go / No-Go open', finder: 'Nothing in progress' })
})

test('one task fails, one service returns errors and the rest is well', async () => {
  const everything = await Promise.all(
    PRODUCTS.map(async ({ id }) => ({
      endpoints: await google.loadEndpoints(id),
      services: await google.loadServices(id),
      tasks: await google.loadTasks(id),
      databases: await google.loadDatabases(id),
    })),
  )
  const all = (key) => everything.flatMap((product) => product[key] ?? [])
  assert.ok(all('endpoints').length === 6 && all('endpoints').every((endpoint) => endpoint.up))
  assert.ok(all('databases').length === 4 && all('databases').every((database) => database.running && database.cpu && database.disk))
  assert.deepEqual(all('services').filter((service) => service.errors > 0).map((service) => service.name), ['studio-captions'])
  assert.deepEqual(all('tasks').filter((task) => task.failingStreak > 0).map((task) => task.name), ['studio-export-license'])
})

test('Slack has alerts, and the person using it is in the team', async () => {
  const alerts = await loadAlerts('demo')
  assert.equal(alerts.length, 4)
  const { people } = schedule('2026-12-21')
  assert.equal(people.find((person) => person.email === 'ada@example.com')?.name, 'Ada Reyes')
  assert.equal(await googleAccount(), 'ada@example.com')
})

test('nothing outside the made-up company gets an answer', async () => {
  const world = worldAt(Date.now())
  assert.throws(() => world('https://example.org/'), /does not reach example.org/)
  assert.throws(() => world('https://shop.example.com.attacker.test/'), /does not reach/)
  assert.equal(world('https://api.github.com/user').status, 404)
  assert.equal(world('https://run.googleapis.com/v2/projects/acme-finder/other').status, 404)
})
