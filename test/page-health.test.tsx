// @vitest-environment jsdom
import { getAllByRole, getByRole, getByText, queryByRole } from '@testing-library/dom'
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import HealthPage from '../src/app/health/page.tsx'
import { ago, broken, database, endpoint, health, ok, recovered, service, task } from './support/fixtures.ts'
import { portalKnows, search, serve, under, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')

const titles = (page: HTMLElement) => getAllByRole(page, 'heading', { level: 2 }).map(wordsOf)
const rowOf = (page: HTMLElement, name: string) => wordsOf(getByRole(page, 'link', { name }).closest('tr'))

test('when all is well, each part says so and the rest is one click away', async () => {
  portalKnows()
  const page = await serve(<HealthPage {...search({ product: 'studio' })} />)
  assert.match(wordsOf(page), /What Sentry and Datadog say is in On call\./)
  assert.deepEqual(titles(page), ['Health checks', 'Services', 'Scheduled tasks', 'Databases'])
  assert.match(wordsOf(under(page, 'Health checks')), /WebStudioAnswering/)
  assert.match(wordsOf(under(page, 'Services')), /No service needs a look\.See 1 service with few or no errors/)
  assert.match(wordsOf(under(page, 'Scheduled tasks')), /No task is failing\.See 1 other task/)
  assert.match(rowOf(page, 'studio-web'), /Studio, changed 30 h agoRunning0100$/)
  assert.match(rowOf(page, 'studio-thumbnails'), /Last run workedEvery 15 min1 h ago$/)
  assert.match(rowOf(page, 'studio-postgres-production'), /PostgreSQL 18Running20%30%$/)
})

test('what fails comes first, and each state has its own words', async () => {
  portalKnows({
    health: () =>
      health({
        endpoints: ok([
          endpoint(),
          endpoint({ name: 'Slow one', url: 'https://slow.test', ms: 4200 }),
        ]),
        services: ok([
          service({ name: 'broken', ready: false, deployedAt: null }),
          service({ name: 'failing' }, [[100, 50]]),
          service({ name: 'earlier' }, [[1000, 50], [100, 1]]),
          recovered({ name: 'fixed' }),
          service({ name: 'idle' }, [[0, 0]]),
        ]),
        tasks: ok([
          task({ name: 'stuck', failingStreak: 507, streakCapped: true, lastSuccessAt: null }),
          task({ name: 'tripped', failingStreak: 1, lastSuccessAt: ago(3) }),
          task({ name: 'paused', paused: true, schedule: null }),
          task({ name: 'going', lastResult: 'running' }),
          task({ name: 'new', lastResult: 'unknown', lastRunAt: null }),
        ]),
        databases: ok([database({ name: 'down', running: false, cpu: null, disk: 0.9 })]),
      }),
  })
  const page = await serve(<HealthPage {...search({ product: 'studio' })} />)
  assert.deepEqual(titles(page), ['Services', 'Scheduled tasks', 'Databases', 'Health checks'])
  assert.match(wordsOf(under(page, 'Health checks')), /Slow oneStudioSlow, 4\.2 s/)
  assert.match(rowOf(page, 'broken'), /^brokenStudioNot ready/)
  assert.match(rowOf(page, 'failing'), /Failing now5050%/)
  assert.match(rowOf(page, 'earlier'), /Errors today/)
  assert.match(rowOf(page, 'fixed'), /Recovered/)
  assert.match(rowOf(page, 'idle'), /Idle0None$/)
  assert.match(rowOf(page, 'stuck'), /500\+ failed in a rowNo success in the runs that could be read/)
  assert.match(rowOf(page, 'tripped'), /1 failed in a rowLast worked 3 h ago/)
  assert.match(rowOf(page, 'paused'), /PausedBy hand/)
  assert.match(rowOf(page, 'going'), /Running now/)
  assert.match(rowOf(page, 'new'), /Never run.*Never$/)
  assert.match(rowOf(page, 'down'), /Not runningNo data90%$/)
  assert.ok(getByRole(page, 'img', { name: /failing: server errors per hour over 24 hours, highest 50 at/ }))
})

test('what could not be read says why, and what nobody checks is said too', async () => {
  const nothing = broken('No access to Google Cloud')
  portalKnows({
    health: (id) =>
      id === 'shop'
        ? health({ services: ok(null), tasks: ok(null), endpoints: ok([endpoint({ up: false, note: 'Answered 503' })]) })
        : health({ endpoints: nothing, services: nothing, tasks: nothing, databases: nothing }),
  })
  const page = await serve(<HealthPage {...search()} />)
  assert.match(wordsOf(under(page, 'Health checks')), /No data for Studio health checksNo access.*WebStudioAnswered 503/)
  assert.ok(getByText(under(page, 'Services'), /No data for Shop services/))
  assert.ok(getByText(under(page, 'Scheduled tasks'), /No data for Shop workers/))
  assert.ok(!queryByRole(under(page, 'Services'), 'table'))

  portalKnows({ health: () => health({ databases: nothing }) })
  assert.ok(!queryByRole(under(await serve(<HealthPage {...search({ product: 'studio' })} />), 'Databases'), 'table'))
})

test('when every service needs a look, there is no rest to open', async () => {
  portalKnows({ health: () => health({ services: ok([service({ name: 'broken', ready: false })]) }) })
  const page = await serve(<HealthPage {...search({ product: 'studio' })} />)
  assert.equal(under(page, 'Services').querySelectorAll('details').length, 0)
})
