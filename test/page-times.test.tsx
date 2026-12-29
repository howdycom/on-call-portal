// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import TimesPage from '../src/app/pulls/times/page.tsx'
import { portalData } from '../src/lib/copilot/data.ts'
import { ago, mergesInto, NOW, run, suitesOf, team } from './support/fixtures.ts'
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
  /** How many of the last releases are not in GitHub's list. */
  lost?: number
  fails?: (asked: string) => boolean
}

/** GitHub, with these pull requests in each repository. What it is not told to answer is the one of the demo. */
async function github({ merged = {}, open = {}, lost = 0, fails = () => false }: World) {
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
  await rm('.cache', { recursive: true, force: true })
  connect(NOW, (address: string, init?: RequestInit) => {
    const { query = '', variables = {} } = JSON.parse(String(init?.body ?? '{}')) as { query?: string; variables?: { q?: string } }
    const { q } = variables
    if (fails(q ?? (query || address))) return new Response('', { status: 500 })
    if (address.includes('/deploy.yml/') || address.includes('/deploy-on-merge.yml/')) return Response.json({ workflow_runs: RUNS.slice(lost) })
    if (query.includes('states:MERGED')) return Response.json(mergesInto(...RUNS))
    if (query.includes('checkSuites(')) return Response.json(suitesOf(query, RUNS, 'deploy.yml', 'main'))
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

const pageOf = async (world: Parameters<typeof github>[0], params = {}) => {
  await github(world)
  return serve(<TimesPage {...search(params)} />)
}
const STUCK = 'Approved and stuck'
const TIMES = 'From ready for review to production'
/** The rows of the products, without the ones of each step. */
const rowsOf = (page: HTMLElement) => getAllByRole(getAllByRole(under(page, TIMES), 'table')[0]!, 'row').slice(1).map(wordsOf)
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
  assert.equal(shop, 'Shop8 hMergeIn 22 of 22 changes8 hLast 7 daysSlower')
  assert.equal(studio, 'StudioNo approved change reached production in these days.')
  assert.equal(finder, 'Finder6 hOnly 3 changes, too few to say more.')
  const chart = getByRole(page, 'img', { name: /^Shop, typical change by week/ })
  assert.match(chart.getAttribute('aria-label') ?? '', /28 Oct to 3 Nov, too few to tell;.*9 Dec to 15 Dec, too few to tell; 16 Dec to 22 Dec, 8 h$/)
  // Three weeks have enough changes. None of them follows another one, so no line joins them.
  const moves = chart.querySelector('path')?.getAttribute('d')?.match(/[ML]/g)?.join('')
  assert.deepEqual([chart.querySelectorAll('i').length, moves], [3, 'MMM'])

  // Finder has too few for its steps to say anything.
  const steps = getAllByRole(under(page, TIMES), 'table')[1]!
  assert.deepEqual(getAllByRole(steps, 'row').map(wordsOf), [
    'ProductFirst approvalAnother approvalMergeRelease',
    'Shop1 hMost skip it6 h1 h',
  ])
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
  // Without enough changes in any product, there are no steps to see.
  assert.equal(queryByRole(under(quiet, TIMES), 'group'), null)
})

test('two steps that are close are both named, and a line joins the weeks that follow each other', async () => {
  const slow = several(9, 1, 5).map((one, index) => ({ ...one, number: 900 + index, createdAt: ago(60) }))
  const shop = [...[1, 15, 22, 36].flatMap((days) => several(12, days, 5)), ...slow]
  const page = await pageOf({ merged: { shop } }, { product: 'shop' })
  // With one product, no group and no sentence has to say which one it is.
  assert.match(rowsOf(page)[0] ?? '', /^Shop7 hMergeIn 12 of 21 changes; first approval, in 9.*Last 7 days$/)
  const path = getByRole(page, 'img', { name: /^Shop, typical change by week/ }).querySelector('path')
  assert.equal(path?.getAttribute('d')?.match(/[ML]/g)?.join(''), 'MMLM')
})

test('a product with nothing to compare with has no word about it', async () => {
  const page = await pageOf({ merged: { shop: several(20, 1, 5) }, open: { shop: [waiting(1, 30)] } }, { product: 'shop' })
  assert.equal(rowsOf(page)[0], 'Shop7 hMergeIn 20 of 20 changes7 hLast 7 days')
  assert.match(wordsOf(getAllByRole(under(page, TIMES), 'table')[1]!), /Shop1 hMost skip it5 h1 h$/)
  assert.match(wordsOf(groups(page)[0]!), /^Add the label to merge1Change 1/)
})

test('a week that has just begun to fill has no time next to the line', async () => {
  const page = await pageOf({ merged: { shop: several(20, 9, 5) } }, { product: 'shop' })
  assert.equal(rowsOf(page)[0], 'Shop7 hMergeIn 20 of 20 changes')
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
  // The portal remembers what it learned of each list, so this one starts without a memory, as after a deploy.
  vi.resetModules()
  const { default: Page } = await import('../src/app/pulls/times/page.tsx')
  const { serve: show } = await import('./support/pages.tsx')
  const warn = vi.spyOn(console, 'warn')
  const shop = weeks(4, 4)
  const read = async (world: World) => {
    await github({ merged: { shop }, ...world })
    return rowsOf(await show(<Page {...search({ product: 'shop' })} />))[0]
  }
  // When the merges cannot be compared with the list, no time is better than a wrong one.
  const failed = await read({ lost: 5, fails: (asked) => asked.includes('states:MERGED') })
  assert.match(failed ?? '', /^ShopNo data\. GitHub answered with an error/)
  assert.equal(await read({ lost: 5 }), 'Shop6 hMergeIn 22 of 22 changes6 hLast 7 days')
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
  assert.equal(studio.howLongChangesTake.readyToProduction, null)
  assert.deepEqual(shop.approvedAndStillOpen, { total: 0, approvedOverADayAgo: 0, whatToDo: [], oldestApproval: [] })
})
