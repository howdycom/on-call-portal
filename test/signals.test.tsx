// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import assert from 'node:assert/strict'
import { afterEach, test } from 'vitest'
import { NobodyHas, SignalGaps, SignalList } from '../src/components/signals.tsx'
import { monitorWith } from '../src/lib/on-call/monitors.ts'
import { failingMonitors, reasonOf, triage, volumeOf, type Signal } from '../src/lib/on-call/signals.ts'
import { ago, broken, failingMonitor, finding, group, HOUR, NOW, ok, team, trackedError } from './support/fixtures.ts'
import { wordsOf } from './support/pages.tsx'

afterEach(cleanup)

type Known = Parameters<typeof SignalList>[0]
const known = (over: Partial<Known> = {}): Known => ({
  slack: ok([]),
  errors: ok([]),
  monitors: ok([]),
  findings: [],
  state: team(),
  now: NOW,
  ...over,
})
const ids = (signals: Signal[]) => signals.map(({ id }) => id)
const flat = (count: number) => Array<number>(14).fill(count)
const TAKEN = { eyes: ['UANA00001'] }
const CLOSED = { checks: ['UANA00001'] }

/** An error that nobody has to look at: old, small and as always. */
const quiet = (over: Parameters<typeof trackedError>[0] = {}) =>
  trackedError({ state: 'known', days: flat(1), last24Hours: 1, people: 0, ...over })

const show = (over: Partial<Known>) => {
  cleanup()
  return render(<SignalList {...known(over)} />).container
}
const rowsOf = (page: Element) => [...page.querySelectorAll('.signal')].map(wordsOf)
const labels = (page: Element) => [...page.querySelectorAll('h3')].map(wordsOf)
const next = (over: Partial<Known>, more = false) => {
  cleanup()
  const props = known(over)
  const { first } = triage(props)
  return wordsOf(render(<NobodyHas first={first} more={more} readsSlack={props.slack.state === 'ok'} now={NOW} />).container)
}
const gaps = (over: Partial<Known>) => {
  cleanup()
  return wordsOf(render(<SignalGaps {...known(over)} />).container)
}

test('an error is worth a look when it came back, is new, grows or happens a lot, and only if it still happens', () => {
  const why = (over: Parameters<typeof trackedError>[0]) => reasonOf(quiet(over), NOW)
  assert.equal(why({}), null)
  assert.equal(why({ state: 'back' }), 'back')
  assert.equal(why({ state: 'back', last24Hours: 0 }), null)
  assert.equal(why({ state: 'new', firstSeen: ago(2) }), 'new')
  assert.equal(why({ state: 'new', firstSeen: ago(73) }), null)
  assert.equal(why({ firstSeen: ago(5) }), 'new')
  assert.equal(why({ state: 'growing', last24Hours: 2 }), 'growing')
  assert.equal(why({ state: 'growing', last24Hours: 1 }), null)
  assert.equal(why({ days: flat(5), last24Hours: 20 }), 'growing')
  assert.equal(why({ days: flat(1), last24Hours: 19 }), null)
  assert.equal(why({ days: flat(15), last24Hours: 15 }), 'often')
  assert.equal(why({ days: flat(15), last24Hours: 9 }), null)
  assert.equal(why({ state: 'growing', firstSeen: ago(20), last24Hours: 60 }), 'new')
})

test('a usual day does not count today, yesterday or the days before the error existed', () => {
  assert.deepEqual(volumeOf(trackedError({ days: [...flat(2).slice(2), 50, 90] }), NOW), { week: 150, before: 14, usual: 2 })
  const young = trackedError({ firstSeen: ago(4 * 24), days: [0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 6, 6, 9, 9] })
  assert.equal(volumeOf(young, NOW).usual, 5)
  assert.equal(volumeOf(trackedError({ firstSeen: ago(1), days: [...flat(0).slice(1), 4] }), NOW).usual, 0)
})

test('what is in several tools is one row, with who has it, and what nobody has goes first', () => {
  const { first, taken, closed } = triage(
    known({
      errors: ok([
        trackedError(),
        trackedError({ key: 'sentry-2', people: 40 }),
        trackedError({ key: 'sentry-3', state: 'new', firstSeen: ago(1) }),
        quiet({ key: 'sentry-4', days: flat(20), last24Hours: 20 }),
        trackedError({ key: 'sentry-5' }),
        trackedError({ key: 'sentry-6', lastSeen: ago(30) }),
      ]),
      monitors: ok([
        failingMonitor(),
        failingMonitor({ key: 'datadog-2', state: 'warning' }),
        failingMonitor({ key: 'datadog-3' }),
      ]),
      slack: ok([
        group({ key: 'sentry-2', title: 'The words of Slack' }),
        group({ key: 'sentry-5', ...TAKEN }),
        group({ key: 'sentry-6', ...CLOSED, at: NOW - 5 * HOUR }),
        group({ key: 'datadog-3-app-a', title: 'App A', ...TAKEN }),
        group({ key: 'datadog-3-app-b', title: 'App B' }),
        group({ key: 'bot', source: 'Deploys', title: 'Only in Slack' }),
      ]),
    }),
  )
  assert.deepEqual(ids(first), [
    'datadog-1',
    'datadog-3-app-b',
    'sentry-2',
    'sentry-1',
    'sentry-3',
    'bot',
    'datadog-2',
    'sentry-4',
  ])
  assert.deepEqual(ids(taken), ['datadog-3-app-a', 'sentry-5'])
  assert.equal(closed, 1)
  assert.equal(first[1]?.title, 'App B')
  assert.equal(first[2]?.title, 'The coupon is applied twice')
})

test('new counts as much as growing, and without people the times decide', () => {
  const errors = ok([
    trackedError({ key: 'sentry-1', people: 4, last24Hours: 6 }),
    trackedError({ key: 'sentry-2', people: 6, last24Hours: 6, state: 'new', firstSeen: ago(0.4) }),
    trackedError({ key: 'sentry-3', people: 0, last24Hours: 5000 }),
    trackedError({ key: 'sentry-4', people: 1, last24Hours: 3 }),
  ])
  assert.deepEqual(ids(triage(known({ errors })).first), ['sentry-3', 'sentry-2', 'sentry-1', 'sentry-4'])
})

test('what happens a lot goes on the list while it goes on, unless somebody has it or closed it', () => {
  const placed = (over: Parameters<typeof trackedError>[0] = {}, alert: Parameters<typeof group>[0] | null = null) => {
    const errors = ok([quiet({ key: 'sentry-4', days: flat(20), last24Hours: 20, ...over })])
    const { first, taken, later, closed } = triage(known({ errors, slack: ok(alert ? [group({ key: 'sentry-4', ...alert })] : []) }))
    return { first: first.length, taken: taken.length, later: later.errors.length, closed }
  }
  const nowhere = { first: 0, taken: 0, later: 0, closed: 0 }
  assert.deepEqual(placed(), { ...nowhere, first: 1 })
  assert.deepEqual(placed({ last24Hours: 0 }), { ...nowhere, later: 1 })
  assert.deepEqual(placed({ last24Hours: 9 }), { ...nowhere, later: 1 })
  // Sentry told about it days ago, and does not do it again.
  assert.deepEqual(placed({}, { at: NOW - 100 * HOUR }), { ...nowhere, first: 1 })
  assert.deepEqual(placed({}, { at: NOW - 100 * HOUR, ...TAKEN }), { ...nowhere, taken: 1 })
  assert.deepEqual(placed({}, { at: NOW - 26 * HOUR, ...CLOSED }), { ...nowhere, closed: 1 })
  assert.deepEqual(placed({}, { at: NOW - 100 * HOUR, ...CLOSED }), nowhere)
})

test('a monitor that fails never leaves the page, however old it is or whoever closed it', () => {
  const closedAt = (hours: number) => {
    const slack = ok([group({ key: 'datadog-1-app', ...CLOSED, at: NOW - hours * HOUR })])
    const { first, taken, closed } = triage(known({ monitors: ok([failingMonitor()]), slack }))
    return { first: ids(first), taken: ids(taken), closed, row: rowsOf(show({ monitors: ok([failingMonitor()]), slack }))[0] ?? '' }
  }
  const recent = closedAt(5)
  assert.deepEqual([recent.first, recent.taken, recent.closed], [[], ['datadog-1-app'], 0])
  assert.match(recent.row, /Closed in Slack/)
  const goesOn = closedAt(100)
  assert.deepEqual([goesOn.first, goesOn.taken, goesOn.closed], [['datadog-1-app'], [], 0])
  assert.match(goesOn.row, /Closed, but it goes on/)
  const old = failingMonitor({ key: 'datadog-9', since: ago(8 * 24) })
  assert.deepEqual(ids(triage(known({ monitors: ok([old, failingMonitor()]), errors: ok([trackedError()]) })).first), [
    'datadog-1',
    'sentry-1',
    'datadog-9',
  ])
})

test('a product counts the monitors that fail, except what its findings already say', () => {
  const count = (over: Partial<Known>) => failingMonitors(known(over)).map(({ key }) => key)
  const monitors = ok([failingMonitor(), failingMonitor({ key: 'datadog-2', state: 'warning' })])
  assert.deepEqual(count({ monitors }), ['datadog-1'])
  assert.deepEqual(count({ monitors: broken('No.') }), [])
  const slack = ok([group({ key: 'datadog-1-app', names: ['studio-thumbnails'] })])
  const findings = [finding({ part: 'studio-thumbnails' })]
  assert.deepEqual(count({ monitors, slack }), ['datadog-1'])
  assert.deepEqual(count({ monitors, slack, findings }), [])
})

/** App A is close to failing, and app B fails. */
const twoApps = monitorWith(failingMonitor({ title: 'The app is slow' }), [
  { part: 'app:a', state: 'warning', since: ago(9 * 24) },
  { part: 'app:b', state: 'failing', since: ago(1) },
])

test('a 👀 on one app of a monitor does not cover another one that fails and never arrived in Slack', () => {
  const alert = { key: 'datadog-1-app-a', title: 'The app is slow on app:a', names: ['studio-thumbnails'] }
  const monitors = ok([twoApps])
  for (const reaction of [TAKEN, CLOSED]) {
    const slack = ok([group({ ...alert, ...reaction })])
    assert.deepEqual(ids(triage(known({ monitors, slack })).first), ['datadog-1'])
  }
  const slack = ok([group({ ...alert, ...TAKEN })])
  const page = show({ monitors, slack })
  assert.deepEqual(labels(page), ['Nobody said they are on these', 'Somebody is on these'])
  const [alone, taken] = rowsOf(page)
  assert.match(alone ?? '', /^Problem: The app is slowFailing for 1 h\..*app:b.*No alert in Slack/)
  assert.match(taken ?? '', /^Needs a look: The app is slow on app:aClose to failing for 9 days\..*app:a.*Ana Paz is on it/)
  assert.match(next({ monitors, slack }), /^1 to look at, and nobody said they are on it“The app is slow”, in Finder: failing for 1 h\./)
  // The page can already tell about the first one, and the second one still counts for its product.
  const findings = [finding({ part: 'studio-thumbnails' })]
  assert.equal(failingMonitors(known({ monitors, slack, findings })).length, 1)
  const both = ok([group(alert), group({ ...alert, key: 'datadog-1-app-b', title: 'The app is slow on app:b' })])
  assert.equal(failingMonitors(known({ monitors, slack: both, findings: [finding({ part: 'studio-other' })] })).length, 1)
})

test('two old warnings of one monitor are two lines, each with its name', () => {
  const since = ago(9 * 24)
  const monitor = monitorWith(twoApps, ['app:a', 'app:b'].map((part) => ({ part, state: 'warning' as const, since })))
  const slack = ok([group({ key: 'datadog-1-app-a', title: 'The app is slow on app:a', at: NOW - 100 * HOUR })])
  const { later } = triage(known({ monitors: ok([monitor]), slack }))
  assert.deepEqual(
    later.monitors.map(({ key, title, parts }) => [key, title, parts]),
    [
      ['datadog-1-app-a', 'The app is slow on app:a', ['app:a']],
      ['datadog-1', 'The app is slow', ['app:b']],
    ],
  )
})

test('what somebody closed comes back only if it goes on a day later', () => {
  const closedAt = (hours: number, error = trackedError()) => {
    const { first, closed } = triage(known({ errors: ok([error]), slack: ok([group({ ...CLOSED, at: NOW - hours * HOUR })]) }))
    return { first: ids(first), closed }
  }
  assert.deepEqual(closedAt(20), { first: [], closed: 1 })
  assert.deepEqual(closedAt(26), { first: ['sentry-1'], closed: 0 })
  assert.deepEqual(closedAt(26, trackedError({ state: 'growing' })), { first: ['sentry-1'], closed: 0 })
  assert.deepEqual(closedAt(26, quiet()), { first: [], closed: 1 })
  assert.deepEqual(closedAt(100, quiet()), { first: [], closed: 0 })
})

test('what is old and quiet can wait, and what Slack told in the last days never does', () => {
  const old = failingMonitor({ key: 'datadog-9', since: ago(8 * 24) })
  const { first, taken, noData, later } = triage(
    known({
      errors: ok([
        quiet({ key: 'sentry-7', days: [...flat(0).slice(1), 1] }),
        quiet({ key: 'sentry-8', days: flat(3) }),
        quiet({ key: 'sentry-9', days: [...flat(4).slice(7), ...flat(0).slice(7)], last24Hours: 0 }),
        quiet({ key: 'sentry-10' }),
        quiet({ key: 'sentry-11' }),
      ]),
      monitors: ok([
        old,
        failingMonitor({ key: 'datadog-8', since: null }),
        failingMonitor({ key: 'datadog-7', state: 'noData' }),
        failingMonitor({ key: 'datadog-6', state: 'noData', since: ago(9 * 24) }),
        failingMonitor({ key: 'datadog-5', state: 'noData', since: ago(9 * 24) }),
      ]),
      slack: ok([
        group({ key: 'sentry-10' }),
        group({ key: 'sentry-11', at: NOW - 100 * HOUR, ...TAKEN }),
        group({ key: 'sentry-old', at: NOW - 100 * HOUR }),
        group({ key: 'datadog-5-app', ...TAKEN }),
      ]),
    }),
  )
  assert.deepEqual(ids(first), ['datadog-8', 'sentry-10', 'datadog-9'])
  assert.deepEqual(ids(taken), ['datadog-5-app'])
  assert.deepEqual(ids(noData), ['datadog-7'])
  assert.deepEqual(
    later.errors.map(({ key, week }) => [key, week]),
    [
      ['sentry-8', 21],
      ['sentry-11', 7],
      ['sentry-7', 1],
    ],
  )
  assert.deepEqual(
    later.monitors.map(({ key }) => key),
    ['datadog-6'],
  )
})

test('an alert that recovered in Slack does not count while its tool says that it fails', () => {
  const slack = ok([group({ key: 'datadog-1-app', recovered: true, ...TAKEN }), group({ key: 'bot', recovered: true })])
  const { first, taken } = triage(known({ monitors: ok([failingMonitor()]), slack }))
  assert.deepEqual([ids(first), ids(taken)], [['datadog-1-app'], []])
  assert.match(
    rowsOf(show({ monitors: ok([failingMonitor()]), slack }))[0] ?? '',
    /Recovered in SlackOn it\? Say so in #engineeringOpen in SlackOpen in Datadog$/,
  )
})

test('the page does not say twice what is already to look at now, nor what is of another product', () => {
  const errors = ok([trackedError(), trackedError({ key: 'sentry-2', product: 'studio' })])
  const slack = ok([group({ names: ['studio-thumbnails'] })])
  assert.deepEqual(ids(triage(known({ errors, slack, findings: [finding({ part: 'studio-thumbnails' })] })).first), ['sentry-2'])
  assert.deepEqual(ids(triage({ ...known({ errors, slack }), product: 'shop' }).first), ['sentry-1'])
})

test('each row says why it is there, with its numbers', () => {
  const page = show({
    errors: ok([
      trackedError(),
      trackedError({ key: 'sentry-2', state: 'new', firstSeen: ago(0.4), total: 7, people: 1 }),
      trackedError({ key: 'sentry-3', state: 'new', firstSeen: ago(0.4), total: 1, people: 0 }),
      trackedError({ key: 'sentry-4', state: 'growing', days: flat(9), last24Hours: 64, people: 0 }),
      trackedError({ key: 'sentry-5', state: 'growing', days: [...flat(0).slice(1), 30], last24Hours: 30, people: 0 }),
      quiet({ key: 'sentry-6', days: flat(17), last24Hours: 17 }),
      quiet({ key: 'sentry-8' }),
      quiet({ key: 'sentry-9', days: [...flat(1).slice(1), 0], last24Hours: 0 }),
    ]),
    slack: ok([
      group({ key: 'sentry-8' }),
      group({ key: 'sentry-9', ...TAKEN, replies: 2 }),
    ]),
  })
  const rows = rowsOf(page)
  const has = (part: RegExp) =>
    assert.ok(
      rows.some((row) => part.test(row)),
      `${String(part)} in ${rows.join('\n')}`,
    )
  has(
    /^Needs a look: .*It came back after it was resolved in Sentry\. 31 times in 24 hours, 142 in 7 days\..*18 people affectedLast time 12 min ago/,
  )
  has(/New\. First time 24 min ago, and 7 times since then\..*1 person affected/)
  has(/New\. It happened once, 24 min ago\./)
  has(/It is growing\. 64 times in 24 hours, against 9 on a usual day\./)
  has(/It is growing\. 30 times in 24 hours, against less than 1 on a usual day\./)
  has(/^Needs a look: .*It happens a lot, and it goes on\. 119 times in 7 days, 17 of them in the last 24 hours\./)
  has(/twice1 time in 24 hours, 7 in 7 days\..*Not taken yetOpen in SlackOpen in Sentry$/)
  has(/Not in the last 24 hours\. 6 times in 7 days\..*2 replies.*Ana Paz is on it/)
  assert.deepEqual(labels(page), ['Nobody said they are on these', 'Somebody is on these'])
  const say = [...page.querySelectorAll('.signal-care a')].map((link) => [link.getAttribute('href'), link.getAttribute('aria-label')])
  assert.deepEqual(say[0], [
    'https://acme.slack.com/archives/C0000000002',
    '#shop-alerts: The coupon is applied twice',
  ])
})

test('a monitor says for how long and where, and one without data is apart', () => {
  const page = show({
    errors: null,
    monitors: ok([
      failingMonitor({ parts: ['host:a'] }),
      failingMonitor({ key: 'datadog-2', since: null, parts: ['host:a', 'host:b', 'host:c', 'host:d', 'host:e'] }),
      failingMonitor({ key: 'datadog-3', state: 'warning', since: ago(1) }),
      failingMonitor({ key: 'datadog-4', state: 'noData', since: ago(6), title: 'The backup finished' }),
      failingMonitor({ key: 'datadog-5', state: 'noData', since: null, title: 'The report arrived' }),
      failingMonitor({ key: 'datadog-6', state: 'noData', title: 'The queue is empty', since: ago(2) }),
    ]),
    slack: ok([group({ key: 'datadog-6-app', title: 'The queue is empty' })]),
  })
  const [one, many, silent, warning] = rowsOf(page)
  assert.match(one ?? '', /^Problem: .*Failing for 2 h\..*host:a.*No alert in SlackOn it\? Say so in #engineeringOpen in Datadog$/)
  assert.match(many ?? '', /Failing now in 5 places\..*host:a, host:b, host:c and 2 more/)
  assert.match(silent ?? '', /^Needs a look: .*Close to failing for 1 h\./)
  assert.match(warning ?? '', /^No data: The queue is emptyNo data for 2 h\..*Not taken yet/)
  assert.match(
    wordsOf(page),
    /Finder, no data from “The backup finished”Nothing arrived in Datadog for 6 h, so this may be well or not\. Open in Datadog/,
  )
  assert.match(wordsOf(page), /The report arrived”Nothing arrives in Datadog, so/)
  assert.deepEqual(labels(page), ['Nobody said they are on these', 'No data, so nobody knows'])
  assert.equal(page.querySelectorAll('.signal-days').length, 0)
})

test('a long list is folded, and what can wait says why and where it goes away', () => {
  const page = show({
    errors: ok([...Array.from({ length: 10 }, (_, index) => trackedError({ key: `sentry-${index + 20}` })), quiet()]),
    monitors: ok([
      failingMonitor({ state: 'warning', since: ago(10 * 24) }),
      failingMonitor({ key: 'datadog-2', state: 'noData', since: ago(9 * 24) }),
    ]),
  })
  const [more, later] = [...page.querySelectorAll('details')]
  assert.match(wordsOf(more), /^See 2 more that nobody said they are on/)
  assert.equal(more?.querySelectorAll('.signal').length, 2)
  assert.match(
    wordsOf(later),
    /^See 1 error that can wait, 1 old warning and 1 monitor with no data for daysAn error is here when.*archive it in Sentry\. A monitor is here after a week/,
  )
  assert.match(wordsOf(later), /The coupon is applied twice ?Shop, SHOP-21J, 7 times in 7 days/)
  assert.match(wordsOf(later), /Search takes longer than 3 seconds ?Finder, close to failing for 10 days/)
  assert.doesNotMatch(wordsOf(show({ monitors: ok([failingMonitor({ state: 'warning', since: ago(10 * 24) })]) })), /archive it in Sentry/)
  assert.doesNotMatch(wordsOf(show({ errors: ok([quiet()]) })), /mute it/)
})

test('what could not be read is never told as calm', () => {
  assert.match(wordsOf(show({})), /^No other alerts are open$/)
  const blind = wordsOf(show({ errors: broken('Sentry does not answer.'), monitors: broken('No token.') }))
  assert.match(
    blind,
    /The portal cannot see the errors in SentrySentry does not answer\. Only the ones that arrive in Slack are here\./,
  )
  assert.match(blind, /The portal cannot see the monitors in DatadogNo token\./)
  assert.match(blind, /No other alerts are open in what was read/)
  const old = wordsOf(show({ errors: { ...ok([]), at: NOW - 20 * 60_000 }, monitors: ok([], 'Datadog is limiting.') }))
  assert.match(old, /The errors in Sentry are a copy from Tue 22 Dec, 10:40The portal is bringing it up to date\./)
  assert.match(old, /The monitors in Datadog are a copy from Tue 22 Dec, 10:59Datadog is limiting\./)
})

test('without Slack the list says that it does not know who has each one', () => {
  const page = show({ slack: broken('Slack refused the token.'), errors: ok([trackedError()]) })
  assert.match(wordsOf(page), /^The portal cannot see who is on each alertSlack refused the token\./)
  assert.match(rowsOf(page)[0] ?? '', /Not known who has itOpen in Sentry$/)
  assert.deepEqual(labels(page), [])
  const blind = show({ slack: broken('No.'), errors: broken('No.') })
  assert.match(wordsOf(blind), /The portal cannot see the errors in SentryNo\. None of them is here\./)
})

test('a portal that only reads Slack says the same as before', () => {
  const page = show({ errors: null, monitors: null, slack: ok([group({ replies: 1 }, 3)]) })
  assert.match(wordsOf(page), /Cannot read the profileShopSentry2 h ago3 times1 replyNot taken yetOpen in Slack$/)
  assert.equal(wordsOf(show({ errors: null, monitors: null })), 'No other alerts are open')
  const closed = show({ errors: null, monitors: null, slack: ok([group(CLOSED), group({ key: 'b', ...CLOSED })]) })
  assert.equal(wordsOf(closed), 'No other alerts are open2 more alerts are closed.')
  const old = show({ errors: null, monitors: null, slack: ok([], 'Slack is limiting.') })
  assert.match(wordsOf(old), /^This is a copy from Tue 22 Dec, 10:59Slack is limiting\./)
  assert.doesNotMatch(wordsOf(show({ errors: null, monitors: null, slack: broken('No.') })), /are open/)
})

test('one line says how many wait for somebody, and which is the first', () => {
  assert.equal(next({}), '')
  const errors = ok([trackedError(), trackedError({ key: 'sentry-2', people: 1 }), trackedError({ key: 'sentry-3' })])
  const slack = ok([group({ key: 'sentry-3', ...TAKEN })])
  assert.equal(
    next({ errors, slack, monitors: ok([failingMonitor()]) }, true),
    '3 more to look at, and nobody said they are on themFirst, “Search takes longer than 3 seconds”, in Finder: failing for 2 h. See the 3',
  )
  assert.match(next({ monitors: ok([failingMonitor({ since: null })]) }), /^1 to look at, .* on it“Search .*in Finder: failing now\. See it$/)
  assert.match(next({ errors: ok([trackedError()]) }), /in Shop: it came back\./)
  assert.match(next({ errors, slack: broken('No.') }), /^3 to look atFirst, /)
  assert.match(next({ slack: ok([group()]) }), /“Cannot read the profile”, in Shop\. See it$/)
})

test('the front page says what it could not read', () => {
  assert.equal(gaps({}), '')
  assert.equal(gaps({ errors: null, monitors: null }), '')
  assert.equal(
    gaps({ errors: broken('No.'), monitors: broken('No.') }),
    'The portal cannot see the errors in Sentry and the monitors in Datadog.',
  )
  assert.equal(
    gaps({ slack: broken('Slack refused the token.') }),
    'It is not known who is already on each problem. Slack refused the token.',
  )
  assert.equal(gaps({ slack: ok([], 'Slack is limiting.') }), 'What is in Slack is a copy from Tue 22 Dec, 10:59.')
})
