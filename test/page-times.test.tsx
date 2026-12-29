// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { getAllByRole, getByRole, queryByText } from '@testing-library/dom'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import TimesPage from '../src/app/pulls/times/page.tsx'
import { portalData } from '../src/lib/copilot/data.ts'
import { ago, mergesInto, NOW, run, suitesOf, team, workWeeks } from './support/fixtures.ts'
import { search, serve, under, wordsOf } from './support/pages.tsx'

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.stubEnv('GITHUB_TOKEN', 'token')
})
afterEach(() => void vi.useRealTimers())

const DAY = 24

interface Node {
  number: number
  mergedAt: string | null
  [field: string]: unknown
}
type Pulls = Record<string, Node[]>

const node = (number: number, readyHours: number, approvals: number[], over: object = {}): Node => ({
  number,
  mergedAt: null,
  title: `Change ${number}`,
  url: `https://github.test/pull/${number}`,
  createdAt: ago(readyHours),
  author: { login: 'ana', __typename: 'User' },
  timelineItems: { nodes: [] },
  reviews: { nodes: approvals.map((hours) => ({ createdAt: ago(hours), author: { __typename: 'User' } })) },
  ...over,
})

/** Some that reached production a number of days ago, after a review of an hour, some hours until the merge, and an hour of release. */
const several = (count: number, days: number, wait: number) =>
  Array.from({ length: count }, (_, index) => {
    const merged = days * DAY + 1
    return node(days * 100 + index, merged + wait + 1, [merged + wait], { mergedAt: ago(merged) })
  })
const weeks = (now: number, before: number) => [
  ...several(20, 1, now),
  ...several(2, 8, now),
  ...several(20, 20, before),
  ...several(20, 40, before),
]
const waiting = (number: number, approvedHours: number, over: object = {}) =>
  node(number, approvedHours + 1, [approvedHours], {
    baseRefName: 'develop',
    reviewDecision: 'APPROVED',
    mergeable: 'MERGEABLE',
    labels: { nodes: [] },
    ...over,
  })

const NOTHING = { data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } }
/** One release for each day, that lasts an hour. */
const RUNS = Array.from({ length: 70 }, (_, day) =>
  run({ created_at: ago(day * DAY + 1), updated_at: ago(day * DAY), head_sha: `release${day}` }),
)

interface World {
  merged?: Pulls
  open?: Pulls
  runs?: typeof RUNS
  /** How many of the last releases are not in GitHub's list. */
  lost?: number
  fails?: (asked: string) => boolean
}

/** GitHub, with these pull requests in each repository. What it is not told to answer is the one of the demo. */
async function github({ merged = {}, open = {}, runs = RUNS, lost = 0, fails = () => false }: World) {
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
  await rm('.cache', { recursive: true, force: true })
  connect(NOW, (address: string, init?: RequestInit) => {
    const { query = '', variables = {} } = JSON.parse(String(init?.body ?? '{}')) as { query?: string; variables?: { q?: string } }
    const { q } = variables
    if (fails(q ?? (query || address))) return new Response('', { status: 500 })
    if (address.includes('/deploy.yml/') || address.includes('/deploy-on-merge.yml/')) return Response.json({ workflow_runs: runs.slice(lost) })
    if (query.includes('states:MERGED')) return Response.json(mergesInto(...runs))
    if (query.includes('checkSuites(')) return Response.json(suitesOf(query, runs, 'deploy.yml', 'main'))
    const repo = q?.match(/repo:acme\/(\w+)/)?.[1]
    if (!q || !repo || !/is:merged|draft:false/.test(q) || q.includes('label:')) return null
    const [, from, to] = q.match(/merged:(\S+)\.\.(\S+)/) ?? []
    // The open ones are asked for in some ranges of time, and all of them are given in the last one.
    const nodes = from
      ? (merged[repo] ?? []).filter(({ mergedAt }) => mergedAt! >= from && Date.parse(mergedAt!) <= Date.parse(to as string))
      : q.includes(':>=')
        ? (open[repo] ?? [])
        : []
    const answer = structuredClone(NOTHING) as { data: { search: { nodes: Node[] } } }
    answer.data.search.nodes = nodes
    return Response.json(answer)
  })
}

/** The page of a portal that just started, because one that has been running remembers the releases that it saw. */
async function startedPage(world: World, params = {}) {
  vi.resetModules()
  const { default: Page } = await import('../src/app/pulls/times/page.tsx')
  const { serve: show } = await import('./support/pages.tsx')
  await github(world)
  return show(<Page {...search(params)} />)
}

const pageOf = async (world: Parameters<typeof github>[0], params = {}) => {
  await github(world)
  return serve(<TimesPage {...search(params)} />)
}
const STUCK = 'Approved and stuck'
const TIMES = 'From ready for review to production'
const MOMENTS = 'When to have it ready'
const rowsOf = (page: HTMLElement) => getAllByRole(under(page, TIMES), 'row').slice(1).map(wordsOf)
const movesOf = (chart: HTMLElement) => chart.querySelector('path')?.getAttribute('d')?.match(/[ML]/g)
const groups = (page: HTMLElement) => [...under(page, STUCK).querySelectorAll('details')]

test('the page of times says what to do with the stuck ones, and then how long a change takes', async () => {
  const page = await pageOf({
    merged: { shop: weeks(6, 2), finder: several(3, 1, 4) },
    open: {
      shop: [
        waiting(1, 30, { mergeable: 'CONFLICTING' }),
        waiting(2, 90),
        waiting(3, 2, { labels: { nodes: [{ name: 'ready to merge' }] } }),
        ...[5, 6, 7].map((number) => waiting(number, 50, { labels: { nodes: [{ name: 'ready to merge' }] } })),
      ],
      finder: [waiting(4, 40, { baseRefName: 'staging', mergeable: 'CONFLICTING' })],
    },
  })
  assert.match(
    wordsOf(page),
    /6 approved changes have waited for over a day\. 3 need somebody to do something\. Shop takes longer than before to reach production\./,
  )

  const [conflict, label, queued] = groups(page).map(wordsOf)
  assert.equal(groups(page).length, 3)
  // The oldest one goes first, whatever its product is.
  assert.match(conflict ?? '', /^Resolve the conflict2Shop 1, Finder 1Change 4Finder #4, by ana\. Approved 40 h ago\.Change 1Shop #1, by ana\. Approved 30 h ago\.$/)
  assert.match(label ?? '', /^Add the label to merge1Shop 1Change 2.*Approved 3 days ago\. Needs the label ready to merge\.$/)
  assert.match(queued ?? '', /^Nothing, the merge queue has it3Shop 3Change 5/)

  const [shop, studio, finder] = rowsOf(page)
  assert.equal(shop, 'Shop8 hReview 1 hMerge 6 hRelease 1 h8 hLast 7 daysSlower')
  assert.equal(studio, 'StudioNo approved change reached production in these days.')
  assert.equal(finder, 'Finder6 hOnly 3 changes, too few to say more.')
  const chart = getByRole(page, 'img', { name: /^Shop, typical change by week/ })
  assert.match(chart.getAttribute('aria-label') ?? '', /28 Oct to 3 Nov, too few to tell;.*9 Dec to 15 Dec, too few to tell; 16 Dec to 22 Dec, 8 h$/)
  // The changes of one day count in the seven weeks that have it. They came on three days, and no line joins what is apart.
  assert.deepEqual(movesOf(chart), ['M', ...'LLLLLL', 'M', ...'LLLLLL', 'M', 'L'])
  assert.deepEqual([chart.querySelectorAll('span').length, chart.querySelectorAll('i').length], [50, 1])
  // All of them came on three days, which are too few to compare the days of the week.
  assert.equal(queryByText(page, MOMENTS), null)
})

test('the first sentence fits what happens in each product', async () => {
  const says = async (world: Parameters<typeof github>[0]) => wordsOf(await pageOf(world))
  assert.match(await says({ merged: { shop: weeks(6, 2), finder: weeks(6, 2) } }), /Shop and Finder take longer than before to reach production\./)
  const faster = await says({ merged: { shop: weeks(2, 6) }, open: { shop: [waiting(1, 30)] } })
  assert.match(faster, /1 approved change has waited for over a day\. 1 needs somebody to do something\./)
  assert.match(faster, /Shop4 h.*Faster/)
  assert.doesNotMatch(faster, /longer than before/)
  const calm = await says({ merged: { shop: weeks(4, 4) }, open: { shop: [waiting(1, 30, { labels: { nodes: [{ name: 'ready to merge' }] } })] } })
  assert.match(calm, /1 approved change has waited for over a day\.(?! \d)/)
  assert.doesNotMatch(calm, /Slower|Faster/)
  const quiet = await pageOf({})
  assert.match(wordsOf(quiet), /How long a change takes from review to production\./)
  assert.match(wordsOf(under(quiet, STUCK)), /Nothing approved has waited for a day\.$/)
})

test('the way of each product is as long as its time next to the slowest one', async () => {
  const page = await pageOf({ merged: { shop: several(20, 1, 6), finder: several(20, 1, 2) } })
  const [shop, finder] = [...under(page, TIMES).querySelectorAll<HTMLElement>('.route-bar')]
  assert.deepEqual([shop?.style.width, finder?.style.width], ['100%', '50%'])
  assert.deepEqual([...(shop?.children ?? [])].map((part) => (part as HTMLElement).dataset.tip), ['1 h', '6 h', '1 h'])
  // Studio has none, and Finder has too few for its time to count.
  const few = await pageOf({ merged: { shop: several(20, 1, 2), finder: several(3, 1, 40) } })
  assert.deepEqual([...few.querySelectorAll<HTMLElement>('.route-bar')].map(({ style }) => style.width), ['100%'])
})

/** Shop, with the changes of six weeks and with releases on some days of each one. */
const atWork = (releaseDays: number, releaseOf?: (merged: string) => string): World => {
  const { changes, released } = workWeeks(6, releaseDays)
  const times = releaseOf ? changes.map(({ mergedAt }) => [mergedAt, releaseOf(mergedAt)]) : released.map((time) => [time, time])
  const approved = (at: string) => ({ nodes: [{ createdAt: at, author: { __typename: 'User' } }] })
  return {
    merged: {
      shop: changes.map(({ readyAt, mergedAt }, number) =>
        node(number, 0, [], { createdAt: readyAt, mergedAt, reviews: approved(readyAt) }),
      ),
    },
    runs: [...times, [ago(2000), ago(1999)]].map(([start, end], index) =>
      run({ id: 5000 + index, created_at: start, updated_at: end, head_sha: `work${index}` }),
    ),
  }
}

test('the page says on which days and after what hour a change waits much longer', async () => {
  const world = atWork(3)
  const page = await startedPage({ ...world, merged: { ...world.merged, finder: several(3, 1, 4) } })
  const section = under(page, MOMENTS)
  assert.match(wordsOf(section), /^When to have it readyTypical waits of the last 8 weeks\. Buenos Aires time\.Shop/)
  assert.match(wordsOf(section), /Thursday and Friday take at least twice as long as the best day\./)
  assert.match(wordsOf(section), /After 17:00, at least twice as long as the best time\. Monday to Thursday\./)
  // Studio had no changes at all, so it is not one of those with too few.
  assert.match(wordsOf(section), /Too few changes to tell for Finder\.$/)
  const bars = getAllByRole(section, 'listitem')
  assert.deepEqual(bars.map(wordsOf), [
    '7.5 hMon',
    '7.5 hTue',
    '7.5 hWed',
    '4.2 daysThu',
    '3.2 daysFri',
    '4 hBefore 9:00',
    '3 h9:00 to 13:00',
    '3 h13:00 to 17:00',
    '2.3 daysAfter 17:00',
  ])
  assert.deepEqual(bars.map(({ className }, index) => (className ? index : null)).filter((index) => index !== null), [3, 4, 8])
  assert.equal(bars[3]?.querySelector('i')?.style.height, '80%')
})

test('one slow day is told in the singular, and when nothing changes the wait the page says so', async () => {
  const one = wordsOf(under(await startedPage(atWork(4), { product: 'shop' }), MOMENTS))
  assert.match(one, /Friday takes at least twice as long as the best day\./)
  assert.doesNotMatch(one, /Too few/)
  // A release an hour after each merge.
  const always = atWork(0, (merged) => new Date(Date.parse(merged) + 3_600_000).toISOString())
  const none = wordsOf(under(await startedPage(always, { product: 'shop' }), MOMENTS))
  assert.match(none, /No day makes a clear difference\..*No hour makes a clear difference\./)
})

test('when all but one are slow, the page names the good one', async () => {
  // The releases go out only on Mondays.
  const days = wordsOf(under(await startedPage(atWork(1), { product: 'shop' }), MOMENTS))
  assert.match(days, /Monday is the best day\. The others take at least twice as long\./)
  // The release of what is merged at 8:00 in the morning, which is 11:00 in UTC, takes an hour, and the others take five.
  const early = atWork(0, (merged) => new Date(Date.parse(merged) + (merged.includes('T11:') ? 1 : 5) * 3_600_000).toISOString())
  const hours = wordsOf(under(await startedPage(early, { product: 'shop' }), MOMENTS))
  assert.match(hours, /Before 9:00 is the best time\. The others take at least twice as long\. Monday to Thursday\./)
})

test('with changes of only some hours, the hours are not compared', async () => {
  const { merged, runs } = atWork(3)
  // The ones of 9:00 in the morning, which is 12:00 in UTC.
  const early = merged!.shop!.filter(({ mergedAt }) => mergedAt!.includes('T12:'))
  const shop = [0, 1, 2, 3].flatMap((copy) => early.map((one) => ({ ...one, number: one.number + copy * 1000 })))
  const section = under(await startedPage({ merged: { shop }, runs }, { product: 'shop' }), MOMENTS)
  assert.match(wordsOf(section), /Too few changes to compare the hours\./)
})

test('an hour with few changes has no bar', async () => {
  const { merged, runs } = atWork(3)
  const shop = merged!.shop!.filter(({ mergedAt }) => !mergedAt!.includes('T11:'))
  const all = [...shop, ...shop.map((one) => ({ ...one, number: one.number + 1000 }))]
  const first = getAllByRole(under(await startedPage({ merged: { shop: all }, runs }, { product: 'shop' }), MOMENTS), 'listitem')[5]!
  assert.deepEqual([wordsOf(first), first.querySelector('i')], ['Too fewBefore 9:00', null])
})

test('a product with nothing to compare with has no word about it', async () => {
  const page = await pageOf({ merged: { shop: several(20, 1, 5) }, open: { shop: [waiting(1, 30)] } }, { product: 'shop' })
  assert.equal(rowsOf(page)[0], 'Shop7 hReview 1 hMerge 5 hRelease 1 h7 hLast 7 days')
  assert.match(wordsOf(groups(page)[0]!), /^Add the label to merge1Change 1/)
})

test('a week that has just begun to fill has no time next to the line', async () => {
  const page = await pageOf({ merged: { shop: several(20, 9, 5) } }, { product: 'shop' })
  assert.equal(rowsOf(page)[0], 'Shop7 hReview 1 hMerge 5 hRelease 1 h')
  assert.equal(getByRole(page, 'img', { name: /^Shop, typical change by week/ }).querySelectorAll('i').length, 0)
})

test('what could not be read says so, and leaves the rest', async () => {
  const none = await pageOf({ fails: () => true }, { product: 'shop' })
  assert.match(rowsOf(none)[0] ?? '', /^ShopNo data\. GitHub answered with an error/)
  assert.match(wordsOf(under(none, STUCK)), /No data for ShopGitHub answered/)
  assert.doesNotMatch(wordsOf(under(none, STUCK)), /Nothing approved/)

  const partly = await pageOf(
    { merged: { shop: weeks(6, 2) }, open: { shop: [waiting(1, 30)] }, fails: (asked) => asked.includes('/actions/') },
    { product: 'shop' },
  )
  assert.match(rowsOf(partly)[0] ?? '', /^ShopNo data\. GitHub answered with an error/)
  assert.equal(groups(partly).length, 1)
})

test('a release that GitHub leaves out of its list does not make the changes look slower', async () => {
  const warn = vi.spyOn(console, 'warn')
  const shop = weeks(4, 4)
  const read = async (world: World) => rowsOf(await startedPage({ merged: { shop }, ...world }, { product: 'shop' }))[0]
  // When the merges cannot be compared with the list, no time is better than a wrong one.
  const failed = await read({ lost: 5, fails: (asked) => asked.includes('states:MERGED') })
  assert.match(failed ?? '', /^ShopNo data\. GitHub answered with an error/)
  assert.equal(await read({ lost: 5 }), 'Shop6 hReview 1 hMerge 4 hRelease 1 h6 hLast 7 days')
  assert.match(String(warn.mock.lastCall?.[0]), /^GitHub left 5 of the runs of deploy\.yml/)
})

test('an old copy of the releases is told, because the times come from them', async () => {
  const world = { merged: { shop: weeks(4, 4) } }
  await pageOf(world, { product: 'shop' })
  const { cached } = await import('../src/lib/cache.ts')
  await cached('releases-shop', 0, () => Promise.reject(new Error('GitHub is limiting how often it can be asked.')), { force: true })
  const page = await serve(<TimesPage {...search({ product: 'shop' })} />)
  assert.match(wordsOf(page), /GitHub is limiting how often it can be asked\./)
  assert.match(rowsOf(page)[0] ?? '', /^Shop6 h/)
})

test('the copilot is told when there are too few changes, and never invents a time', async () => {
  await github({ merged: { shop: several(3, 1, 2) } })
  const [shop, studio] = JSON.parse((await portalData(team(), [])).now).products
  const { merged, readyToProduction } = shop.howLongChangesTake
  assert.deepEqual([merged, readyToProduction.inTheLastDays.pullRequests, readyToProduction.inTheWeeksBefore], [3, 3, null])
  assert.equal(readyToProduction.comparedWithBefore, 'Too few to tell')
  assert.equal(readyToProduction.steps[2].medianInTheWeeksBefore, 'Too few to tell')
  assert.deepEqual([readyToProduction.steps[2].median, readyToProduction.byWeek.at(-1).median], ['2 h', 'Too few to tell'])
  assert.equal(readyToProduction.byTheDayWhenItWasReady, 'Too few to tell')
  assert.equal(studio.howLongChangesTake.readyToProduction, null)
  assert.deepEqual(shop.approvedAndStillOpen, { total: 0, approvedOverADayAgo: 0, whatToDo: [], oldestApproval: [] })
})

test('the copilot knows where the time goes and which days are slow', async () => {
  const { merged, runs } = atWork(3)
  const shop = merged!.shop!.filter(({ mergedAt }) => !mergedAt!.includes('T11:'))
  await github({ merged: { shop: [...shop, ...shop.map((one) => ({ ...one, number: one.number + 1000 }))] }, runs })
  vi.resetModules()
  const { portalData: started } = await import('../src/lib/copilot/data.ts')
  const [told] = JSON.parse((await started(team(), [])).now).products
  const { whereTheTimeOfATypicalChangeGoes: route, byWeek, ...rest } = told.howLongChangesTake.readyToProduction
  assert.deepEqual(route.map(({ part }: { part: string }) => part), ['Review', 'Merge', 'Release'])
  assert.equal(byWeek.length, 8)
  assert.deepEqual(rest.byTheDayWhenItWasReady[3], { when: 'Thursday', changes: 36, median: '4.2 days', atLeastTwiceTheShortest: true })
  assert.deepEqual(rest.waitForAReleaseByTheHourOfTheMergeFromMondayToThursday[0], {
    when: 'Before 9:00',
    changes: 0,
    median: 'Too few to tell',
    atLeastTwiceTheShortest: false,
  })
})
