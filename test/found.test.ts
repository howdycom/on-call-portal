import assert from 'node:assert/strict'
import { test } from 'vitest'
import type { AlertGroup, SlackAlert } from '../src/lib/on-call/alerts.ts'
import { ALERT_BEFORE_MS, compare, deliveries, foundText, LASTING_MS, SAME_MS, SURE_MS } from '../src/lib/on-call/found.ts'
import { pageAddress } from '../src/lib/hosted.ts'
import { plainLink, slackLink } from '../src/lib/on-call/notices.ts'
import type { FoundProblem, OnCallState } from '../src/lib/on-call/types.ts'
import type { Finding, FindingKind } from '../src/lib/types.ts'

const NOW = Date.parse('2026-12-22T14:00:00Z')
const MINUTE = 60_000
const nothing = () => false

const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'task-finder-cv-worker',
  kind: 'task',
  product: 'finder',
  severity: 'critical',
  title: 'cv-worker keeps failing',
  detail: 'Its last 4 runs failed.',
  since: null,
  url: 'https://console.test/task',
  linkLabel: 'Open runs',
  part: 'cv-worker',
  ...over,
})
const warning = finding({ severity: 'warning' })

const alertAt = (at: number, over: Partial<SlackAlert> = {}): AlertGroup => {
  const latest: SlackAlert = {
    id: 'C1-1',
    key: 'sentry-1',
    product: 'finder',
    source: 'Sentry',
    title: 'Error',
    at,
    url: 'https://slack.test/1',
    recovered: false,
    warning: false,
    replies: 0,
    eyes: [],
    checks: [],
    names: ['cv-worker-production'],
    hosts: [],
    ...over,
  }
  return { key: latest.key, latest, earlier: [], times: 1 }
}

/** Runs one round after another, each at its minute and with a new check, and says in which minutes something was told. */
function rounds(
  steps: [minute: number, open: Finding[], unread?: FindingKind[]][],
  alerts: AlertGroup[] = [],
  checked = (minute: number) => minute,
) {
  let found: Record<string, FoundProblem> = {}
  const told: number[] = []
  for (const [minute, open, unread = []] of steps) {
    const result = compare(found, open, () => NOW + checked(minute) * MINUTE, ({ kind }) => unread.includes(kind as FindingKind), alerts, NOW + minute * MINUTE)
    found = result.found
    if (result.news.length > 0) told.push(minute)
  }
  return { told, found }
}

test('something serious is told once, after it failed in two checks', () => {
  assert.ok(SURE_MS > MINUTE && SURE_MS < 2 * MINUTE)
  assert.deepEqual(
    rounds([
      [0, [finding()]],
      [1, [finding()]],
      [2, [finding()]],
      [3, [finding()]],
    ]).told,
    [2],
  )
  assert.deepEqual(
    rounds([
      [0, [finding()]],
      [1, []],
      [2, [finding()]],
      [3, [finding()]],
    ]).told,
    [],
  )
})

test('the same check seen in several rounds counts as one', () => {
  const steps: [number, Finding[]][] = [0, 1, 2, 3, 4].map((minute) => [minute, [finding()]])
  assert.deepEqual(rounds(steps, [], () => 0).told, [])
  assert.deepEqual(rounds(steps, [], (minute) => (minute < 3 ? 0 : 2)).told, [3])
})

test('the rest is told only when it stays for an hour, and again if it becomes serious', () => {
  assert.equal(LASTING_MS, 60 * MINUTE)
  assert.deepEqual(
    rounds([
      [0, [warning]],
      [59, [warning]],
      [60, [warning]],
      [61, [warning]],
    ]).told,
    [60],
  )
  assert.deepEqual(
    rounds([
      [0, [warning]],
      [60, [warning]],
      [61, [finding()]],
      [62, [warning]],
      [63, [finding()]],
    ]).told,
    [60, 61],
  )
  assert.deepEqual(
    rounds([
      [0, [warning]],
      [5, [finding()]],
    ]).told,
    [5],
  )
})

test('a problem that comes back soon is the same one, and later it is a new one', () => {
  assert.equal(SAME_MS, 60 * MINUTE)
  const start: [number, Finding[]][] = [
    [0, [finding()]],
    [2, [finding()]],
    [3, []],
  ]
  assert.deepEqual(rounds([...start, [62, [finding()]], [64, [finding()]]]).told, [2])
  assert.deepEqual(rounds([...start, [63, []], [64, [finding()]], [66, [finding()]]]).told, [2, 66])
  assert.deepEqual(rounds([...start, [63, []]]).found, {})
})

test('one that recovered is over', () => {
  const over = finding({ severity: 'recovered' })
  assert.deepEqual(
    rounds([
      [0, [over]],
      [90, [over]],
    ]),
    { told: [], found: {} },
  )
  assert.equal(
    rounds([
      [0, [finding()]],
      [2, [finding()]],
      [3, [over]],
    ]).found[over.id]?.gone,
    NOW + 3 * MINUTE,
  )
})

test('a problem is not taken as fixed while what it comes from could not be read, and nothing else keeps it', () => {
  const missing = (unread: FindingKind[]): [number, Finding[], FindingKind[]?][] => [
    [0, [finding()]],
    [2, [finding()]],
    [3, [], unread],
    [120, [], unread],
    [121, [finding()]],
    [123, [finding()]],
  ]
  assert.deepEqual(rounds(missing(['task'])).told, [2])
  assert.deepEqual(rounds(missing(['queue', 'release'])).told, [2, 123])
})

test('what already has its alert in Slack is not told twice, but an old alert or one of another part does not count', () => {
  const steps: [number, Finding[]][] = [
    [0, [finding()]],
    [2, [finding()]],
    [3, [finding()]],
  ]
  assert.deepEqual(rounds(steps, [alertAt(NOW - ALERT_BEFORE_MS)]).told, [])
  assert.deepEqual(rounds(steps, [alertAt(NOW + MINUTE)]).told, [])
  assert.deepEqual(rounds(steps, [alertAt(NOW - ALERT_BEFORE_MS - 1)]).told, [2])
  assert.deepEqual(rounds(steps, [alertAt(NOW, { names: ['linkedin-worker'] })]).told, [2])
  assert.deepEqual(rounds(steps, [alertAt(NOW, { recovered: true })]).told, [2])
})

test('nothing changes in what is kept while a problem goes on', () => {
  const { found } = rounds([
    [0, [finding(), finding({ id: 'other' })]],
    [2, [finding(), finding({ id: 'other' })]],
  ])
  const next = compare(found, [finding({ id: 'other' }), finding()], () => NOW + 5 * MINUTE, nothing, [], NOW + 5 * MINUTE)
  assert.equal(JSON.stringify(next.found), JSON.stringify(found))
})

const team = (withoutSlack: string[] = []): OnCallState => ({
  version: 1,
  people: ['a', 'b', 'c'].map((id) => ({
    id,
    name: `Name ${id}`,
    slackId: withoutSlack.includes(id) ? null : `U${id}`,
    email: null,
    lead: false,
  })),
  rotations: [{ from: '2026-12-21', onCall: ['a', 'b', 'c'], releases: ['c', 'a', 'b'] }],
  confirmed: true,
  covers: [],
  changes: [],
  sent: [],
  seen: {},
  found: {},
  phones: {},
  calls: null,
})
const release = finding({ id: 'release-shop', kind: 'release', product: 'shop', title: 'The last production release failed' })

test('a release goes to whoever runs them, and everything else to who is on call, in one message each', () => {
  const news = [finding(), release, finding({ id: 'other' })]
  const { all, nobody } = deliveries(team(), news, NOW)
  assert.deepEqual(
    all.map(({ person, findings }) => [person.id, findings.map(({ id }) => id)]),
    [
      ['a', ['task-finder-cv-worker', 'other']],
      ['c', ['release-shop']],
    ],
  )
  assert.deepEqual(nobody, [])
  const [backup] = deliveries(team(['c']), [release], NOW).all
  assert.deepEqual([backup?.person.id, backup?.insteadOf], ['b', 'Name c'])
  assert.deepEqual(deliveries(team(['a', 'b', 'c']), news, NOW), { all: [], nobody: news })
})

const portal = (path: string) => pageAddress(path, { PORTAL_URL: 'https://portal.test' })
const noPortal = (path: string) => pageAddress(path, {})

test('one problem says what it is, where to look and what to do', () => {
  assert.equal(
    foundText({ findings: [finding({ title: 'A <b> & c' })] }, slackLink, portal),
    [
      'New problem in Finder: <https://console.test/task|A &lt;b&gt; &amp; c>. Its last 4 runs failed.',
      '<https://portal.test/on-call/guide?topic=background|What to do>',
    ].join('\n'),
  )
  assert.equal(
    foundText(
      { findings: [finding({ url: null, title: 'x < y', detail: 'a & b' })], insteadOf: 'Name a' },
      slackLink,
      noPortal,
    ),
    'New problem in Finder: x &lt; y. a &amp; b\nName a has no Slack ID in the on-call portal, so this comes to you.',
  )
  assert.equal(foundText({ findings: [] }, slackLink, portal), '')
})

test('several problems go in one list', () => {
  assert.deepEqual(foundText({ findings: [finding(), release] }, plainLink, noPortal).split('\n'), [
    'The on-call portal found 2 new problems.',
    '• Finder: cv-worker keeps failing. Its last 4 runs failed.',
    '• Shop: The last production release failed. Its last 4 runs failed.',
  ])
  const lines = foundText(
    { findings: Array.from({ length: 12 }, (_, index) => finding({ title: `T${index + 1}`, detail: 'D.' })) },
    plainLink,
    portal,
  ).split('\n')
  assert.equal(lines[0], 'The on-call portal found 12 new problems.')
  assert.deepEqual(
    [lines[1], lines[10], lines[11], lines[12]],
    ['• Finder: T1. D.', '• Finder: T10. D.', 'And 2 more.', 'What to do'],
  )
})
