import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  assess,
  inPlainWords,
  queueFinding,
  releaseFindings,
  serviceFindings,
  sortFindings,
  stageFindings,
  taskFinding,
  verdict,
  withMonitors,
  type Standing,
} from '../src/lib/status.ts'
import { ago, broken, endpoint, finding, health, NOW, ok, release, releaseInfo, service, stage, task } from './support/fixtures.ts'
import { mergeQueue, queuedPull } from './support/queue.ts'

test('a service that could not start is a problem, with its errors or without them', () => {
  const failing = service({ ready: false }, [[100, 50]])
  assert.deepEqual(
    serviceFindings([failing, service({ ready: false, name: 'other' }), service()]).map(({ title }) => title),
    ['The Studio site is not ready', 'The Studio site is returning errors', 'other is not ready'],
  )
})

test('a task says how many times it failed and what happens next', () => {
  const told = (over: object) => {
    const { severity, title, detail } = taskFinding(task(over), NOW) ?? {}
    return [severity, title, detail]
  }
  const name = 'The thumbnail task'
  assert.deepEqual(told({ failingStreak: 1 }), ['warning', `${name} failed its last run`, 'It will try again on schedule.'])
  assert.deepEqual(told({ failingStreak: 2, schedule: null }), [
    'warning',
    `${name} failed its last runs`,
    'It was started by hand.',
  ])
  assert.deepEqual(told({ failingStreak: 4 }), ['critical', `${name} keeps failing`, 'Its last 4 runs failed.'])
  assert.deepEqual(told({ failingStreak: 505, streakCapped: true })[2], 'At least 500 runs in a row have failed.')
  assert.deepEqual(told({ failingStreak: 4, schedule: null, lastRunAt: null }), [undefined, undefined, undefined])
})

test('a failed release says what production still runs, when it is known', () => {
  const failed = (over = {}) => release({ result: 'failure', label: 'v2', ...over })
  const [known] = releaseFindings(releaseInfo({ releases: [failed(), release()] }), 'No access.')
  assert.match(known?.detail ?? '', /^No access\. Production still runs v1, released /)
  const [unknown] = releaseFindings(releaseInfo({ releases: [failed(), failed({ finishedAt: null })] }))
  assert.deepEqual([unknown?.title, unknown?.detail, unknown?.since], [
    'The last 2 production releases failed',
    'No successful release was found in the recent history.',
    null,
  ])
  const attempts = { releases: [release()], failedAttempts: [failed({ finishedAt: ago(1) })] }
  assert.equal(releaseFindings(releaseInfo(attempts), 'No access.')[0]?.detail, 'No access. Production stays on v1.')
  assert.equal(releaseFindings(releaseInfo(attempts))[0]?.detail, 'Production stays on v1.')
})

test('a stopped release links to where it stopped, when there is a place', () => {
  const [linked] = stageFindings(stage({ state: 'blocked', link: { label: 'Open the run', url: 'https://run.test' } }), false)
  assert.deepEqual([linked?.url, linked?.linkLabel], ['https://run.test', 'Open the run'])
  const [bare] = stageFindings(stage({ state: 'blocked' }), false)
  assert.deepEqual([bare?.url, bare?.linkLabel], [null, ''])
})

test('the worst comes first, then the newest, and what has no date keeps its place', () => {
  const list = [
    finding({ id: 'old', since: ago(5) }),
    finding({ id: 'over', severity: 'recovered' }),
    finding({ id: 'new', since: ago(1) }),
    finding({ id: 'look', severity: 'warning', since: null }),
    finding({ id: 'look too', severity: 'warning', since: null }),
  ]
  assert.deepEqual(
    sortFindings(list).map(({ id }) => id),
    ['new', 'old', 'look', 'look too', 'over'],
  )
})

test('what could not be read is said, and what is old is said too', () => {
  const nothing = broken('No access')
  const all = { endpoints: nothing, services: nothing, tasks: nothing, databases: nothing }
  const unread = assess('studio', health(all), nothing, nothing, null, NOW)
  assert.deepEqual([unread.sites, unread.findings, unread.gaps.length, unread.state], [null, [], 6, 'unknown'])
  const old = assess('studio', health({ tasks: ok(null, 'Too slow'), services: ok(null) }), ok(releaseInfo()), ok(stage()), null, NOW)
  assert.deepEqual(old.gaps, [{ product: 'studio', source: 'scheduled tasks', detail: 'Too slow' }])
})

test('a failed release is told once, with the reason that its stage gives', () => {
  const failed = ok(stage({ state: 'failed', title: 'The deploy failed', detail: 'No access.' }))
  const releases = ok(releaseInfo({ releases: [release({ result: 'failure' })] }))
  const both = assess('studio', health({ tasks: ok([task({ failingStreak: 4 })]) }), releases, failed, null, NOW)
  assert.deepEqual(
    both.findings.map(({ kind }) => kind),
    ['release', 'task'].sort((a) => (a === 'task' ? -1 : 1)),
  )
  assert.match(both.findings.find(({ kind }) => kind === 'release')?.detail ?? '', /^No access\./)
  assert.equal(both.state, 'problem')
  const only = assess('studio', health(), ok(releaseInfo()), failed, null, NOW)
  assert.deepEqual([only.state, only.findings.map(({ title }) => title)], ['check', ['The deploy failed']])
})

const standing = (over: Partial<Standing> = {}): Standing => ({
  name: 'Studio',
  sites: [endpoint()],
  state: 'clear',
  findings: [],
  ...over,
})

test('one sentence says how production is', () => {
  const down = endpoint({ up: false })
  const critical = finding()
  const warning = finding({ severity: 'warning' })
  const cases: [Standing[], string][] = [
    [[standing()], 'Studio is up, with no problems'],
    [[standing(), standing()], 'The products are up, with no problems'],
    [[standing({ sites: [down] })], 'Studio is not answering'],
    [
      [standing({ sites: [down] }), standing({ name: 'Shop', sites: [down, endpoint()] })],
      'Studio and part of Shop are not answering',
    ],
    [[standing({ sites: null })], 'Part of production could not be checked'],
    [[standing({ sites: [], findings: [critical] })], '1 problem in production'],
    [[standing({ findings: [critical, warning] })], 'Studio is up, with 1 problem to fix'],
    [[standing({ findings: [warning, warning] })], 'Studio is up, with 2 things to look at'],
    [[standing({ findings: [warning], failingMonitors: 2 })], 'Studio is up, with 3 things to look at'],
    [[standing({ failingMonitors: 1 }), standing()], 'The products are up, with 1 failing monitor'],
    [[standing({ state: 'unknown' })], 'Part of production could not be checked'],
    [[standing({ state: 'partial' })], 'Studio is up. No problems in what was checked'],
  ]
  for (const [products, sentence] of cases) assert.equal(verdict(products), sentence)
})

test('what fails in a product reads without technical names', () => {
  const kinds = ['task', 'service', 'errors', 'database', 'release', 'stage'] as const
  assert.equal(
    inPlainWords(standing({ state: 'problem', findings: kinds.map((kind) => finding({ kind })) })),
    'It is up. 1 background task is failing. 1 background service cannot start. Some requests are failing. Its database needs attention. Its last release failed. Its next release is stopped.',
  )
  const two = [finding(), finding(), finding({ severity: 'recovered' })]
  assert.equal(inPlainWords(standing({ findings: two })), 'It is up. 2 background tasks are failing.')
  assert.equal(inPlainWords(standing({ sites: null, state: 'unknown' })), 'It could not be checked. No problems in what was checked.')
  assert.equal(inPlainWords(standing({ sites: [endpoint({ up: false })], state: 'problem' })), 'Not answering: Web.')
  assert.equal(inPlainWords(standing()), 'It is up, and nothing is failing.')
  assert.equal(inPlainWords(standing({ failingMonitors: 1 })), 'It is up. 1 monitor is failing in Datadog.')
  assert.equal(
    inPlainWords(standing({ findings: two, failingMonitors: 2 })),
    'It is up. 2 background tasks are failing. 2 monitors are failing in Datadog.',
  )
})

test('a failing monitor is something to look at, and does not hide a problem', () => {
  assert.equal(withMonitors(standing(), 0).state, 'clear')
  const [alone, both, worse] = (['unknown', 'check', 'problem'] as const).map((state) => withMonitors(standing({ state }), 1))
  assert.deepEqual([alone?.state, alone?.onlyMonitors], ['check', true])
  assert.deepEqual([both?.state, both?.onlyMonitors], ['check', false])
  assert.deepEqual([worse?.state, worse?.onlyMonitors], ['problem', false])
})

test('a merge queue where something could go in, and nothing did for 3 hours, needs a look', () => {
  const calm = { releases: releaseInfo({ releases: [] }), stage: stage(), readAt: NOW }
  const told = (queue: object, over: Partial<typeof calm> = {}) => {
    const { releases, stage: next, readAt } = { ...calm, ...over }
    return queueFinding(mergeQueue({ next: [queuedPull(8)], waitingSince: ago(9), lastMergeAt: ago(4), ...queue }), releases, next, readAt)
  }
  assert.deepEqual(told({}), {
    id: 'queue-shop',
    kind: 'queue',
    product: 'shop',
    severity: 'warning',
    title: 'The merge queue is not moving',
    detail: '1 pull request waits, and none of them got the turn.',
    since: ago(4),
    url: 'https://github.test/queue',
    linkLabel: 'Open the queue',
  })
  const merging = { ...queuedPull(7), since: ago(5) }
  const stuck = told({ merging, next: [queuedPull(8), queuedPull(9)], lastMergeAt: null })
  assert.deepEqual(
    [stuck?.detail, stuck?.since, stuck?.url, stuck?.linkLabel],
    ['#7 has the turn and does not go in, and 2 pull requests wait behind it.', ago(9), 'https://github.test/pull/7', 'Open #7'],
  )
  assert.equal(told({ merging, next: [] })?.detail, '#7 has the turn and does not go in.')

  // It moves, or nothing waits, or not for long enough.
  assert.equal(told({ lastMergeAt: ago(2.9) }), null)
  assert.equal(told({ waitingSince: null }), null)
  assert.equal(told({ waitingSince: ago(1) }), null)
  assert.equal(told({}, { readAt: NOW - 2 * 3_600_000 }), null)
  // A release holds it on purpose, or let it go a while ago.
  const lock = { locked: true, detail: 'Paused by a release', url: null }
  assert.equal(told({}, { releases: releaseInfo({ lock }) }), null)
  assert.equal(told({}, { stage: stage({ pausesMerges: true }) }), null)
  const open = { locked: false, detail: 'Merges are open', url: null, openSince: ago(1) }
  assert.equal(told({}, { releases: releaseInfo({ releases: [], lock: open }) }), null)
  assert.equal(told({}, { releases: releaseInfo({ releases: [release({ finishedAt: ago(1) })] }) }), null)
  assert.equal(told({}, { releases: releaseInfo({ releases: [release({ startedAt: ago(1), finishedAt: null })] }) }), null)
})

test('the queue of a product counts among its problems, and not among what is checked of production', () => {
  const calm = [health(), ok(releaseInfo({ releases: [] })), ok(stage())] as const
  const stalled = ok(mergeQueue({ product: 'finder', next: [queuedPull(8)], waitingSince: ago(9) }))
  const slow = assess('finder', ...calm, stalled, NOW)
  assert.deepEqual([slow.findings.map(({ id }) => id), slow.gaps], [['queue-finder'], []])
  assert.equal(inPlainWords(slow), 'It is up. Its merge queue is not moving.')
  const unread = assess('finder', ...calm, broken('No access'), NOW)
  assert.deepEqual(unread.gaps, [{ product: 'finder', source: 'the merge queue', detail: 'No access' }])
  assert.deepEqual([unread.state, unread.findings], ['clear', []])
  const [healthy, releases] = calm
  for (const [first, second] of [[broken('No access'), ok(stage())], [releases, broken('No access')]] as const) {
    assert.deepEqual(assess('finder', healthy, first, second, stalled, NOW).findings, [], 'without the release, a pause would look like a stop')
  }
})
