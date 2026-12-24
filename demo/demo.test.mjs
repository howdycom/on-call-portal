import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { schedule } from './company.mjs'
import { install, worldAt } from './network.mjs'

// The real sources read the made-up company, from an empty folder, so a new request that the demo cannot answer fails here.
const before = process.cwd()
const folder = mkdtempSync(path.join(tmpdir(), 'on-call-portal-demo-test-'))
for (const name of ['K_SERVICE', 'GITHUB_APP_ID', 'GITHUB_APP_PRIVATE_KEY']) delete process.env[name]
process.env.PORTAL_CONFIG = path.resolve(import.meta.dirname, '../config/example.json')
process.env.GITHUB_TOKEN = 'demo'
process.chdir(folder)
install()
after(() => {
  process.chdir(before)
  rmSync(folder, { recursive: true, force: true })
})

const { PRODUCTS, SETTINGS } = await import('../src/lib/config.ts')
const github = await import('../src/lib/sources/github.ts')
const google = await import('../src/lib/sources/gcp.ts')
const { loadMergeQueue } = await import('../src/lib/sources/merge-queue.ts')
const { getRepairs } = await import('../src/lib/sources/repairs.ts')
const { decisionTime, loadStage } = await import('../src/lib/sources/stages.ts')
const { lookUpPull } = await import('../src/lib/sources/pull-lookup.ts')
const { loadAlerts } = await import('../src/lib/sources/slack.ts')
const { loadError, loadErrors } = await import('../src/lib/sources/sentry.ts')
const { loadMonitorChanges, loadMonitors } = await import('../src/lib/sources/datadog.ts')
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

test('one queue waits for its release, in another one somebody has the turn, and none of them is stuck', async () => {
  const queues = await Promise.all(PRODUCTS.filter((item) => item.mergeQueue).map((item) => loadMergeQueue(item.id, item.mergeQueue)))
  assert.deepEqual(
    queues.map(({ product, merging, next, skipped }) => [product, merging?.reason ?? null, next.length, skipped.length]),
    [
      ['shop', null, 7, 2],
      ['finder', 'Has a ticket', 2, 1],
    ],
  )
  for (const { waitingSince } of queues) assert.ok(Date.now() - Date.parse(waitingSince) < 2 * 3_600_000)
})

test('a bot repairs for one queue, and three of its pull requests wait for a person', async () => {
  const { data } = await getRepairs('shop')
  assert.deepEqual(data.waiting.map(({ reason }) => reason), ['Only needs to be read', 'Failed: End-to-end tests', 'Needs to be read. Still running: End-to-end tests'])
  assert.ok(data.merged.length > 5 && data.repaired === data.merged.length + 3)
  assert.deepEqual([...new Set(data.merged.map(({ held }) => held))].sort(), [false, true])
  assert.ok(data.merged.some(({ approved }) => approved))
  assert.equal(data.failed, 3)
})

test('the announced release is open at any minute of the hour', async () => {
  for (let minute = 0; minute < 60; minute += 1) {
    const now = Date.UTC(2026, 11, 22, 21, minute)
    const answer = worldAt(now)('https://api.github.com/repos/acme/studio/actions/workflows/production-release.yml/runs?per_page=5')
    const [announced] = (await answer.json()).workflow_runs
    assert.ok(now < Date.parse(decisionTime(announced.created_at, 2)), `at minute ${minute}`)
  }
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

test('Sentry and Datadog have more than Slack, and each one can say what happened before', async () => {
  const errors = await loadErrors(SETTINGS.sentry, 'demo')
  assert.deepEqual(
    errors.map(({ state }) => state),
    ['new', 'known', 'back', 'growing', 'known', 'known', 'known', 'known'],
  )
  assert.ok(errors.every(({ days, url }) => days.length === 14 && url.startsWith('https://acme.sentry.io/issues/')))
  const back = await loadError(SETTINGS.sentry, 'sentry-5177', 'studio', 'demo')
  assert.deepEqual(
    back.changes.map(({ what }) => what),
    ['came back', 'resolved'],
  )
  const monitors = await loadMonitors(SETTINGS.datadog, 'demo')
  assert.deepEqual(
    monitors.map(({ key, state }) => [key, state]),
    [
      ['datadog-8801', 'failing'],
      ['datadog-8802', 'failing'],
      ['datadog-8810', 'noData'],
      ['datadog-8807', 'failing'],
    ],
  )
  assert.equal((await loadMonitorChanges(SETTINGS.datadog, 'datadog-8807', 'demo')).changes.length, 5)
})

test('nothing outside the made-up company gets an answer', async () => {
  const world = worldAt(Date.now())
  assert.throws(() => world('https://example.org/'), /does not reach example.org/)
  assert.throws(() => world('https://shop.example.com.attacker.test/'), /does not reach/)
  assert.equal(world('https://api.github.com/user').status, 404)
  assert.equal(world('https://run.googleapis.com/v2/projects/acme-finder/other').status, 404)
})
