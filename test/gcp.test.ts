import assert from 'node:assert/strict'
import { beforeEach, test, vi } from 'vitest'
import { loadDatabases, loadEndpoints, loadServices, loadTasks } from '../src/lib/sources/gcp.ts'
import { ago, NOW } from './support/fixtures.ts'
import { answerRoutes, answerWeb } from './support/web.ts'

vi.mock('../src/lib/tokens.ts', () => ({ googleToken: async () => 'token' }))
beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(NOW))

test('a health check says what each address answered', async () => {
  answerWeb((url) => {
    if (url.host === 'shop.example.com') return new Response('ok')
    if (url.host === 'admin.example.com') return new Response('no', { status: 503 })
    throw new DOMException('too slow', 'TimeoutError')
  })
  assert.deepEqual(
    (await loadEndpoints('shop')).map(({ name, up, status, note }) => [name, up, status, note]),
    [
      ['Store', true, 200, null],
      ['Admin', false, 503, 'Answered 503'],
      ['API', false, null, 'No answer in 10 seconds'],
    ],
  )
  answerWeb(() => {
    throw new TypeError('fetch failed')
  })
  assert.deepEqual(
    (await loadEndpoints('studio')).map(({ up, note }) => [up, note]),
    [[false, 'Could not connect']],
  )
})

const requests = (service: string, points: [hoursAgo: number, count?: string][], responses?: string) => ({
  resource: { labels: { service_name: `${service}-production` } },
  metric: responses ? { labels: { response_code_class: responses } } : {},
  points: points.map(([hoursAgo, int64Value]) => ({ interval: { endTime: ago(hoursAgo) }, value: { int64Value } })),
})

test('each production service comes with its requests and errors by hour, and the ones with errors first', async () => {
  const named = (name: string, over: object = {}) => ({ name: `projects/p/locations/l/services/${name}`, ...over })
  answerRoutes({
    'run.googleapis.com/v2': {
      services: [
        named('quiet-b-production'),
        named('quiet-a-production'),
        named('busy-production', { updateTime: ago(9), terminalCondition: { state: 'CONDITION_SUCCEEDED' } }),
        named('failing-production', { terminalCondition: { state: 'CONDITION_FAILED' } }),
        named('starting-production', { terminalCondition: { state: 'CONDITION_RECONCILING' } }),
        named('busy-staging'),
      ],
    },
    timeSeries: {
      timeSeries: [
        requests('busy', [[0, '30'], [1, '20'], [40, '999']], '2xx'),
        requests('failing', [[0, '5'], [1]], '2xx'),
        requests('failing', [[0, '4']], '5xx'),
        requests('quiet-a', [[3, '0']]),
      ],
    },
  })
  const services = (await loadServices('studio')) ?? []
  assert.deepEqual(
    services.map(({ name, ready, requests, errors, deployedAt }) => [name, ready, requests, errors, deployedAt]),
    [
      ['failing', false, 9, 4, null],
      ['busy', true, 50, 0, ago(9)],
      ['quiet-a', false, 0, 0, null],
      ['quiet-b', false, 0, 0, null],
      ['starting', true, 0, 0, null],
    ],
  )
  assert.deepEqual(services[0]?.hours.at(-1), { start: ago(1), requests: 9, errors: 4 })
  assert.equal(services[0]?.hours.length, 24)
  assert.match(services[0]?.url ?? '', /run\/detail\/us-central1\/failing-production\/logs\?project=acme-studio$/)
})

test('a product outside Google Cloud has no services or tasks, and an empty project has none either', async () => {
  assert.deepEqual([await loadServices('shop'), await loadTasks('shop')], [null, null])
  answerRoutes({ googleapis: {} })
  assert.deepEqual([await loadServices('finder'), await loadTasks('finder')], [[], []])
})

test('each task comes with its schedule and with how long it has been failing', async () => {
  const job = (name: string, latestCreatedExecution?: object) => ({ name: `projects/p/jobs/${name}`, latestCreatedExecution })
  const plan = (name: string, target: string | null, over: object = {}) => ({
    name: `projects/p/jobs/${name}`,
    schedule: '0 * * * *',
    state: 'ENABLED',
    ...(target ? { httpTarget: { uri: `https://run/jobs/${target}:run` } } : {}),
    ...over,
  })
  const worked = { createTime: ago(4), completionTime: ago(4), succeededCount: 1 }
  const failed = (hours: number) => ({ createTime: ago(hours), completionTime: ago(hours), failedCount: 1 })
  const pages: string[] = []
  answerRoutes({
    'stuck-production/executions': (url: URL) => {
      pages.push(url.searchParams.get('pageToken') ?? 'first')
      return { executions: [failed(pages.length)], nextPageToken: `after ${pages.length}` }
    },
    'back-production/executions': { executions: [{ createTime: ago(0) }, failed(1), failed(2), worked], nextPageToken: 'more' },
    'odd-production/executions': {},
    'cloudscheduler.googleapis.com': {
      jobs: [
        plan('one', 'stuck-production', { timeZone: 'UTC' }),
        plan('two', 'stuck-production', { schedule: '30 * * * *', state: 'PAUSED' }),
        plan('three', 'back-production', { state: 'PAUSED' }),
        plan('call-failed-production', null, { status: { code: 13 }, lastAttemptTime: ago(1), timeZone: 'UTC' }),
        plan('call-worked-production', null, { lastAttemptTime: ago(1), state: 'PAUSED' }),
        plan('call-never-production', null),
        plan('call-unknown-production', null, { status: { code: 5 } }),
        plan('call-staging', null),
      ],
    },
    'run.googleapis.com/v2': {
      jobs: [
        job('stuck-production', { createTime: ago(1), completionStatus: 'EXECUTION_FAILED' }),
        job('back-production', { createTime: ago(0), completionStatus: 'EXECUTION_RUNNING' }),
        job('odd-production', {}),
        job('never-ran-production'),
        job('stuck-staging', { createTime: ago(1) }),
      ],
    },
  })
  const tasks = (await loadTasks('studio')) ?? []
  assert.deepEqual(pages, ['first', 'after 1', 'after 2', 'after 3', 'after 4'])
  assert.deepEqual(
    tasks.map((task) => [task.name, task.schedule, task.paused, task.lastResult, task.failingStreak, task.streakCapped]),
    [
      ['stuck', '0 * * * * | 30 * * * *', false, 'failure', 5, true],
      ['back', '0 * * * *', true, 'running', 2, false],
      ['call-failed', '0 * * * *', false, 'failure', 1, false],
      ['call-unknown', '0 * * * *', false, 'unknown', 1, false],
      ['call-never', '0 * * * *', false, 'unknown', 0, false],
      ['call-worked', '0 * * * *', true, 'success', 0, false],
      ['odd', null, false, 'unknown', 0, false],
    ],
  )
  const [stuck, back, callFailed, callUnknown, , callWorked, odd] = tasks
  assert.deepEqual([stuck?.scheduleZone, stuck?.streakSince, stuck?.lastSuccessAt], ['UTC', ago(5), null])
  assert.deepEqual([back?.scheduleZone, back?.streakSince, back?.lastSuccessAt], [null, ago(2), ago(4)])
  assert.deepEqual([callFailed?.streakSince, callFailed?.lastSuccessAt], [ago(1), null])
  assert.deepEqual([callUnknown?.streakSince, callUnknown?.lastRunAt], [null, null])
  assert.deepEqual([callWorked?.streakSince, callWorked?.lastSuccessAt], [null, ago(1)])
  assert.equal(odd?.lastRunAt, null)
})

test('each database says its engine and how full it is, also when Google Cloud does not know it', async () => {
  const use = (value?: number, id?: string) => ({
    resource: { labels: id ? { database_id: id } : {} },
    metric: {},
    points: [{ interval: { endTime: ago(0) }, value: value === undefined ? {} : { doubleValue: value } }],
  })
  answerRoutes({
    'sqladmin.googleapis.com': { items: [{ name: 'shop-mysql', state: 'RUNNABLE', databaseVersion: 'MYSQL_8_4_3' }] },
    'database/cpu': { timeSeries: [use(0.5, 'p:shop-mysql'), use(undefined, 'p:shop-mysql-replica'), use(0.9)] },
    'database/disk': {},
  })
  assert.deepEqual(
    (await loadDatabases('shop')).map(({ name, engine, running, cpu, disk }) => [name, engine, running, cpu, disk]),
    [
      ['shop-mysql', 'MySQL 8.4', true, 0.5, null],
      ['shop-mysql-replica', 'Unknown', false, null, null],
    ],
  )
  answerRoutes({ googleapis: {} })
  assert.deepEqual(
    (await loadDatabases('studio')).map(({ running }) => running),
    [false],
  )
})
