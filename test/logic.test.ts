import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import { test } from 'vitest'
import example from '../config/example.json' with { type: 'json' }
import { describeSchedule, formatAgo, formatDuration, formatPercent } from '../src/lib/format.ts'
import {
  ageBuckets,
  classifyWaiting,
  clusterReleases,
  distribution,
  productionTimes,
  whyNotMerged,
} from '../src/lib/pull-math.ts'
import { failingStreak } from '../src/lib/sources/gcp.ts'
import { firstZipFile } from '../src/lib/sources/github-client.ts'
import { activeLock, daysTogether, lockEnd, openRanges, recentDays } from '../src/lib/sources/github.ts'
import {
  databaseFindings,
  endpointFindings,
  errorFinding,
  groupGaps,
  inPlainWords,
  productState,
  releaseFindings,
  taskFinding,
  verdict,
  type Standing,
} from '../src/lib/status.ts'
import { describeFailure } from '../src/lib/http.ts'
import { freshness } from '../src/lib/scope.ts'
import { parseSettings, type QueueSettings } from '../src/lib/settings.ts'
import type { EndpointCheck, MergedPull, OpenPull, Release, ServiceHealth, TaskHealth } from '../src/lib/types.ts'

const NOW = Date.parse('2026-12-22T12:00:00Z')
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString()

const pull = (over: Partial<MergedPull> = {}): MergedPull => ({
  product: 'shop',
  number: 1,
  bot: false,
  readyAt: at(10),
  firstApprovedAt: at(6),
  approvedAt: at(6),
  mergedAt: at(4),
  ...over,
})
const release = (over: Partial<Release> = {}): Release => ({
  id: '1',
  label: 'v1',
  sha: 'a',
  startedAt: at(3),
  startKnown: true,
  finishedAt: at(2),
  codeCutAt: at(3),
  result: 'success',
  by: null,
  url: '',
  ...over,
})
const task = (over: Partial<TaskHealth> = {}): TaskHealth => ({
  product: 'finder',
  name: 'sync',
  schedule: '*/30 * * * *',
  scheduleZone: null,
  paused: false,
  lastRunAt: at(0.5),
  lastResult: 'failure',
  failingStreak: 3,
  streakCapped: false,
  streakSince: at(2),
  lastSuccessAt: at(3),
  url: '',
  ...over,
})
const service = (errors: number[], requests = 100): ServiceHealth => ({
  product: 'studio',
  name: 'web',
  ready: true,
  deployedAt: null,
  url: '',
  requests: errors.length * requests,
  errors: errors.reduce((a, b) => a + b, 0),
  hours: errors.map((count, index) => ({ start: at(errors.length - index), requests, errors: count })),
})

const site = (name: string, up: boolean): EndpointCheck => ({
  product: 'shop',
  name,
  url: '',
  status: 200,
  ms: 10,
  note: null,
  up,
})
const standing = (over: Partial<Standing>): Standing => ({
  name: 'Shop',
  sites: [site('Partner', true)],
  state: 'clear',
  findings: [],
  ...over,
})

test('distribution handles empty, odd and even samples', () => {
  assert.equal(distribution([]), null)
  assert.deepEqual(distribution([3, 1, 2]), { median: 2, p90: 3, count: 3 })
  assert.equal(distribution([1, 2, 3, 4])?.median, 2.5)
  assert.equal(distribution(Array.from({ length: 10 }, (_, i) => i + 1))?.p90, 9)
})

test('a change is in production with the next release', () => {
  const older = release({ id: 'older', codeCutAt: at(50), finishedAt: at(49) })
  assert.equal(productionTimes([older, release()])(pull()), at(2))
  // It was merged before the first release on record, so the one that took it out is not known.
  assert.equal(productionTimes([release()])(pull()), null)
  assert.equal(productionTimes([])(pull()), null)
})

test('a release whose code was cut before the merge does not ship it', () => {
  const early = release({ id: 'early', codeCutAt: at(5), finishedAt: at(3.5) })
  assert.equal(productionTimes([early])(pull()), null)
  assert.equal(productionTimes([early, release()])(pull()), at(2))
  assert.equal(productionTimes([early, release({ result: 'failure' })])(pull()), null)
})

test('releases that overlap on the timeline share one mark, failures keep their own', () => {
  const marks = clusterReleases(
    [
      release({ id: 'a' }),
      release({ id: 'b' }),
      release({ id: 'c', result: 'failure' }),
      release({ id: 'd', startedAt: at(60) }),
    ],
    (time) => (NOW - Date.parse(time)) / 3_600_000,
    2,
  )
  assert.deepEqual(marks.map((mark) => mark.releases.map((item) => item.id).join('+')).sort(), ['a+b', 'c', 'd'])
})

test('an open pull request waits on exactly one side', () => {
  const base = { reviewDecision: null, mergeable: 'MERGEABLE', checks: 'SUCCESS' }
  assert.equal(classifyWaiting(base).waiting, 'review')
  assert.equal(classifyWaiting({ ...base, reviewDecision: 'APPROVED' }).waiting, 'merge')
  assert.equal(classifyWaiting({ ...base, reviewDecision: 'APPROVED', checks: 'FAILURE' }).reason, 'Checks failing')
  assert.equal(classifyWaiting({ ...base, reviewDecision: 'APPROVED', mergeable: 'CONFLICTING' }).reason, 'Merge conflict')
  assert.equal(classifyWaiting({ ...base, reviewDecision: 'CHANGES_REQUESTED' }).waiting, 'author')
})

test('what is approved and still open says why, with the rules of the merge queue of its product', () => {
  const rules = parseSettings(example, 'example').products[0]?.mergeQueue as QueueSettings
  const ready = { reviewDecision: 'APPROVED', mergeable: 'MERGEABLE', checks: 'SUCCESS' }
  assert.deepEqual(whyNotMerged({ ...ready, checks: 'FAILURE' }, ['ready to merge'], rules), { todo: 'checks', why: 'Checks failing' })
  assert.deepEqual(whyNotMerged(ready, ['ready to merge', 'Do not merge'], rules), { todo: 'held', why: 'Held by the label Do not merge' })
  assert.deepEqual(whyNotMerged(ready, ['bug'], rules), { todo: 'label', why: 'Needs the label ready to merge' })
  assert.deepEqual(whyNotMerged({ ...ready, checks: 'PENDING' }, ['Ready to merge'], rules), { todo: 'held', why: 'Checks running or held' })
  assert.deepEqual(whyNotMerged(ready, ['ready to merge'], rules), { todo: 'queued', why: 'In the merge queue' })
  assert.deepEqual(whyNotMerged({ ...ready, checks: 'EXPECTED' }, [], null), { todo: 'held', why: 'Checks running or held' })
  assert.deepEqual(whyNotMerged(ready, [], null), { todo: 'merge', why: 'Can be merged' })
  assert.deepEqual(whyNotMerged({ ...ready, mergeable: 'CONFLICTING' }, [], null), { todo: 'conflict', why: 'Merge conflict' })
})

test('days are asked for together, up to a week and only when they follow each other', () => {
  const days = recentDays(10, NOW)
  assert.deepEqual(daysTogether(days), [days.slice(0, 7), days.slice(7)])
  assert.deepEqual(daysTogether(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-05']), [
    ['2026-11-29', '2026-11-30', '2026-12-01'],
    ['2026-12-05'],
  ])
  assert.deepEqual(daysTogether([]), [])
})

test('age buckets count every open pull request once', () => {
  const open = [0.1, 2, 5, 10, 90].map(
    (days): OpenPull => ({
      product: 'shop',
      number: days,
      title: '',
      url: '',
      author: null,
      bot: false,
      readyAt: at(days * 24),
      waiting: 'review',
      reason: '',
      approved: null,
    }),
  )
  assert.deepEqual(
    ageBuckets(open, NOW).map((bucket) => bucket.count),
    [1, 1, 1, 1, 1],
  )
})

test('open ranges cover all time without overlap', () => {
  const ranges = openRanges(NOW)
  assert.equal(ranges.length, 4)
  assert.equal(ranges[0], '>=2026-12-19T12:00:00Z')
  assert.equal(ranges[1], '2026-12-12T12:00:00Z..2026-12-19T11:59:59Z')
  assert.match(ranges[3] ?? '', /^<=/)
})

test('recent days follow the portal time zone', () => {
  assert.deepEqual(recentDays(2, Date.parse('2026-12-22T02:00:00Z')), ['2026-12-20', '2026-12-21'])
})

test('a failing streak ends at the last success and skips unfinished runs', () => {
  const done = (hoursAgo: number, ok: boolean) => ({
    createTime: at(hoursAgo),
    completionTime: at(hoursAgo - 0.1),
    ...(ok ? { succeededCount: 1 } : { failedCount: 1 }),
  })
  assert.deepEqual(failingStreak([{ createTime: at(0) }, done(1, false), done(2, false), done(3, true), done(4, false)]), {
    streak: 2,
    since: at(2),
    lastSuccessAt: at(3),
  })
  assert.equal(failingStreak([done(1, true)]).streak, 0)
})

test('tasks: three failures are a problem, one is a warning, paused and old manual runs are ignored', () => {
  assert.equal(taskFinding(task(), NOW)?.severity, 'critical')
  assert.equal(taskFinding(task({ failingStreak: 1 }), NOW)?.severity, 'warning')
  assert.equal(taskFinding(task({ failingStreak: 0 }), NOW), null)
  assert.equal(taskFinding(task({ paused: true }), NOW), null)
  assert.equal(taskFinding(task({ schedule: null, lastRunAt: at(100) }), NOW), null)
  assert.match(
    taskFinding(task({ failingStreak: 500, streakCapped: true, lastSuccessAt: null }), NOW)?.detail ?? '',
    /At least 500 runs/,
  )
})

test('server errors: failing now, earlier today, recovered and noise', () => {
  assert.equal(errorFinding(service([0, 0, 0, 0, 20]))?.severity, 'critical')
  assert.equal(errorFinding(service([0, 0, 0, 30, 0]))?.severity, 'warning')
  assert.equal(errorFinding(service([30, 0, 0, 0, 0]))?.severity, 'recovered')
  assert.equal(errorFinding(service([1, 0, 0, 0, 1])), null)
  assert.equal(errorFinding(service([0, 0])), null)
})

test('releases: a failed release is a problem until a later one succeeds', () => {
  const info = {
    product: 'shop' as const,
    failedAttempts: [],
    waiting: { total: 0, oldestAt: null, changes: [], url: '' },
    lock: { locked: false, detail: '', url: null },
  }
  assert.equal(releaseFindings({ ...info, releases: [release({ result: 'failure' }), release()] })[0]?.severity, 'critical')
  const twice = releaseFindings({
    ...info,
    releases: [
      release({ result: 'failure', finishedAt: at(1) }),
      release({ result: 'failure', finishedAt: at(5) }),
      release({ label: 'v0' }),
    ],
  })[0]
  assert.equal(twice?.title, 'The last 2 production releases failed')
  assert.equal(twice?.since, at(5))
  assert.match(twice?.detail ?? '', /still runs v0/)
  assert.equal(releaseFindings({ ...info, releases: [release({ result: 'running' }), release()] }).length, 0)
  assert.equal(
    releaseFindings({ ...info, releases: [release()], failedAttempts: [release({ result: 'failure', finishedAt: at(1) })] })[0]
      ?.severity,
    'warning',
  )
  assert.equal(
    releaseFindings({ ...info, releases: [release()], failedAttempts: [release({ result: 'failure', finishedAt: at(9) })] })
      .length,
    0,
  )
})

test('endpoints and databases report only what is wrong', () => {
  const check = { product: 'shop' as const, name: 'API', url: '', status: 200, ms: 10, note: null }
  assert.equal(endpointFindings([{ ...check, up: true }]).length, 0)
  assert.equal(endpointFindings([{ ...check, up: false }])[0]?.severity, 'critical')
  const database = { product: 'shop' as const, name: 'db', engine: '', url: '' }
  assert.equal(databaseFindings([{ ...database, running: true, cpu: 0.1, disk: null }]).length, 0)
  assert.equal(databaseFindings([{ ...database, running: false, cpu: 0.9, disk: 0.9 }]).length, 3)
})

test('unread data is never reported as clear', () => {
  const gap = { product: 'shop' as const, source: 'databases', detail: '' }
  assert.equal(productState([], []), 'clear')
  assert.equal(productState([], [gap]), 'unknown')
  assert.equal(productState([], [], true), 'partial')
  assert.equal(verdict([standing({}), standing({ state: 'partial' })]), 'The products are up. No problems in what was checked')
  assert.equal(verdict([standing({}), standing({ state: 'unknown' })]), 'Part of production could not be checked')
  assert.equal(verdict([standing({}), standing({ sites: null })]), 'Part of production could not be checked')
  assert.equal(verdict([standing({}), standing({ sites: [] })]), 'Part of production could not be checked')
  assert.equal(verdict([standing({}), standing({})]), 'The products are up, with no problems')
  assert.equal(
    inPlainWords(standing({ sites: null, state: 'unknown' })),
    'It could not be checked. No problems in what was checked.',
  )
  assert.equal(inPlainWords(standing({ state: 'partial' })), 'It is up. No problems in what was checked.')
  assert.equal(inPlainWords(standing({})), 'It is up, and nothing is failing.')
})

test('the state of production reads without technical names', () => {
  const failing = [taskFinding(task({ name: 'finder-index-freshness' }), NOW)].flatMap((finding) => finding ?? [])
  assert.equal(failing[0]?.title, 'The search index keeps failing')
  assert.equal(failing[0]?.part, 'finder-index-freshness')
  assert.equal(taskFinding(task({ name: 'unknown-task' }), NOW)?.title, 'unknown-task keeps failing')
  const broken = standing({ name: 'Finder', state: 'problem', findings: failing })
  assert.equal(verdict([standing({}), broken]), 'The products are up, with 1 problem to fix')
  assert.equal(verdict([broken]), 'Finder is up, with 1 problem to fix')
  assert.equal(inPlainWords(broken), 'It is up. 1 background task is failing.')
  const partlyDown = standing({ sites: [site('Partner', true), site('API', false)], state: 'problem' })
  assert.equal(verdict([partlyDown, broken]), 'Part of Shop is not answering')
  assert.equal(inPlainWords(partlyDown), 'Not answering: API.')
  assert.equal(
    verdict([partlyDown, standing({ name: 'Studio', sites: [site('Web', false)] })]),
    'Part of Shop and Studio are not answering',
  )
})

test('page age comes from what was read, and says why the rest is old', () => {
  const failed = { state: 'error' as const, error: 'x', at: NOW }
  const good = { state: 'ok' as const, data: 1, at: NOW - 5 }
  assert.deepEqual(freshness([failed]), { at: NOW, read: false, stale: [] })
  assert.deepEqual(freshness([failed, good, { ...good, refreshError: 'late' }, { ...good, refreshError: 'late' }]), {
    at: NOW - 5,
    read: true,
    stale: ['late'],
  })
})

test('failures read as plain words and group by reason', () => {
  assert.equal(describeFailure('GitHub', 401), 'The GitHub session is not valid. Run "gh auth login".')
  assert.match(describeFailure('Google Cloud', 403), /cannot read this/)
  assert.doesNotMatch(describeFailure('GitHub', 401, true), /gh auth/)
  assert.equal(describeFailure('GitHub', 404, true), 'The portal cannot read this in GitHub.')
  assert.match(describeFailure('GitHub', 502), /502/)
  const gap = { product: 'studio' as const, detail: 'No session' }
  assert.deepEqual(
    groupGaps([
      { ...gap, source: 'services' },
      { ...gap, source: 'databases' },
    ]).map((item) => item.source),
    ['services, databases'],
  )
})

test('the newest record of each release decides the lock', () => {
  const record = (release: string, locked: boolean, hoursAgo: number, until: string | null = null) => ({
    release,
    locked,
    since: at(hoursAgo),
    until,
    run_url: '',
  })
  assert.equal(activeLock([record('a', true, 2), record('a', false, 1)], NOW), null)
  assert.equal(activeLock([record('a', true, 2, at(1))], NOW), null)
  assert.equal(activeLock([record('a', false, 3), record('b', true, 1, at(-1))], NOW)?.release, 'b')
  // The last one to let go says since when merges are open: when it was released, or when its time was over.
  assert.equal(lockEnd([record('a', true, 5), record('a', false, 3), record('b', true, 6, at(2))]), at(2))
  assert.equal(lockEnd([record('a', true, 5), record('a', false, 1), record('b', true, 6, at(2))]), at(1))
  assert.equal(lockEnd([]), null)
})

test('reads a compressed single-file zip', () => {
  const body = deflateRawSync('{"locked":true}')
  const name = Buffer.from('x.json')
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(body.length, 20)
  central.writeUInt32LE(0, 42)
  assert.equal(firstZipFile(Buffer.concat([local, name, body, central, name])), '{"locked":true}')
  assert.throws(() => firstZipFile(Buffer.from('nope')))
})

test('formats durations, ages, shares and schedules in plain words', () => {
  assert.equal(formatDuration(0.5), '30 min')
  assert.equal(formatDuration(26.1), '26 h')
  assert.equal(formatDuration(154), '6.4 days')
  assert.equal(formatAgo(at(0.5), NOW), '30 min ago')
  assert.equal(formatAgo(at(72), NOW), '3 days ago')
  assert.equal(formatPercent(0.0152), '1.5%')
  assert.equal(formatPercent(0.0004), 'under 0.1%')
})

test('schedules read as plain words in the portal time zone', () => {
  const read = (schedule: string, zone: string | null = null) => describeSchedule(schedule, zone, NOW)
  assert.equal(read('*/30 * * * *'), 'Every 30 min')
  assert.equal(read('17 * * * *'), 'Every hour')
  assert.equal(read('0 5,17 * * *', 'America/Chicago'), 'Daily at 08:00 and 20:00')
  assert.equal(read('15 1 * * *', 'Etc/UTC'), 'Daily at 22:15')
  assert.equal(read('0 9 * * 1', 'America/Merida'), 'Mondays at 12:00')
  assert.equal(read('0 1 * * 1', 'Etc/UTC'), 'Sundays at 22:00')
  assert.equal(read('30 3 * * * | 0 * * * *', 'America/Merida'), 'Daily at 06:30; Every hour')
  assert.equal(read('0 9 1 * *'), '0 9 1 * *')
})
