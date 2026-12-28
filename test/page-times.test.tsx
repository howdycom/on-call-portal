// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { getAllByRole, getByRole } from '@testing-library/dom'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import TimesPage from '../src/app/pulls/times/page.tsx'
import { portalData } from '../src/lib/copilot/data.ts'
import { ago, NOW, run, team } from './support/fixtures.ts'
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

/** Some that were merged a number of days ago, an hour after the review began and after a wait of some hours since the approval. */
const several = (count: number, days: number, wait: number) =>
  Array.from({ length: count }, (_, index) => {
    const merged = days * DAY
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
const RUNS = { workflow_runs: [run({ created_at: ago(5), updated_at: ago(4) }), run({ created_at: ago(2000), updated_at: ago(1999) })] }

/** GitHub, with these pull requests in each repository. What it is not told to answer is the one of the demo. */
async function github({ merged = {}, open = {}, fails = () => false }: { merged?: Pulls; open?: Pulls; fails?: (address: string) => boolean }) {
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
  await rm('.cache', { recursive: true, force: true })
  connect(NOW, (address: string, init?: RequestInit) => {
    const q = init?.body ? (JSON.parse(String(init.body)) as { variables: { q?: string } }).variables.q : undefined
    if (fails(q ?? address)) return new Response('', { status: 500 })
    if (address.includes('/deploy.yml/') || address.includes('/deploy-on-merge.yml/')) return Response.json(RUNS)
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
const card = (page: HTMLElement, section: string, name: string) =>
  wordsOf(getByRole(under(page, section), 'heading', { name }).closest('article'))
const STUCK = 'Approved over a day ago and still open'

test('the page of times says where the time goes, whether it gets slower, and what is stuck', async () => {
  const page = await pageOf({
    merged: {
      shop: [...weeks(6, 2), node(9, 8, [2], { mergedAt: ago(1) })],
      studio: weeks(2, 6),
      finder: [node(10, 30, [8], { mergedAt: ago(6) })],
    },
    open: {
      shop: [
        waiting(1, 30, { mergeable: 'CONFLICTING' }),
        waiting(2, 90),
        waiting(3, 2, { labels: { nodes: [{ name: 'ready to merge' }] } }),
      ],
      studio: [waiting(4, 3, { baseRefName: 'main' })],
    },
  })
  assert.match(
    wordsOf(page),
    /Shop takes longer to merge what is approved than in the 6 weeks before\. Studio takes less than before\. 2 approved changes have waited for over a day\./,
  )

  const [shop, , finder] = getAllByRole(under(page, 'Where the time goes'), 'listitem').map(wordsOf)
  assert.match(shop ?? '', /^Shop27 h in all, 9 in 10 within 27 h.*Until approved again0%In 0% of changes.*Until merged.*Median 6 h/)
  assert.match(shop ?? '', /22 changes\. 1 more is not in production yet or had no approval\.$/)
  assert.match(finder ?? '', /1 change, so few that a slow one moves all of this\.$/)
  assert.ok(getByRole(page, 'img', { name: /^Finder: until approved 85%, until approved again 0%, until merged 7\.7%/ }))

  const trend = 'From approved to merged'
  assert.match(card(page, trend, 'Shop'), /^ShopSlower6 h in the last 14 days, 2 h in the 6 weeks before/)
  assert.match(card(page, trend, 'Studio'), /^StudioFaster2 h/)
  assert.equal(card(page, trend, 'Finder'), 'FinderToo few changes to see a trend: 1 in the last 14 days.')
  const chart = getByRole(page, 'img', { name: /^Shop, median by week/ })
  assert.match(chart.getAttribute('aria-label') ?? '', /28 Oct to 3 Nov, too few;.*9 Dec to 15 Dec, too few; 16 Dec to 22 Dec, 6 h$/)
  // Three weeks have enough changes. None of them follows another one, so no line joins them.
  const moves = chart.querySelector('path')?.getAttribute('d')?.match(/[ML]/g)?.join('')
  assert.deepEqual([chart.querySelectorAll('i').length, moves], [3, 'MMM'])

  assert.match(card(page, STUCK, 'Shop'), /^Shop2 of 3 approvedChange 2.*Approved 3 days ago\. Needs the label ready to merge.*Change 1/)
  assert.match(card(page, STUCK, 'Shop'), /Needs the label ready to merge: 1\. Merge conflict: 1\.$/)
  assert.equal(card(page, STUCK, 'Studio'), 'Studio0 of 1 approvedNothing approved has waited for a day.')
  assert.equal(card(page, STUCK, 'Finder'), 'Finder0Nothing approved is open.')
})

test('the first sentence fits what happens in each product', async () => {
  const says = async (merged: Pulls) => wordsOf(await pageOf({ merged }))
  const than = 'than in the 6 weeks before\\.'
  assert.match(await says({ shop: weeks(6, 2), finder: weeks(6, 2) }), new RegExp(`Shop and Finder take longer to merge what is approved ${than}`))
  assert.match(await says({ shop: weeks(2, 6), finder: weeks(2, 6) }), new RegExp(`Shop and Finder take less to merge what is approved ${than}`))
  const same = await says({ shop: [...weeks(4, 4), ...several(20, 9, 4)] })
  assert.match(same, /What is approved takes about as long to merge as in the 6 weeks before\./)
  assert.match(same, /ShopAbout the same4 h/)
  const quiet = await says({})
  assert.match(quiet, /How long a change takes from review to production\./)
  assert.match(quiet, /Nothing that was approved in these days is known to be in production\./)
  assert.match(quiet, /Too few changes to see a trend: 0 in the last 14 days\./)
})

test('a line joins the weeks that follow each other', async () => {
  const page = await pageOf({ merged: { shop: [1, 8, 15, 22, 36].flatMap((days) => several(10, days, 5)) } }, { product: 'shop' })
  const path = getByRole(page, 'img', { name: /^Shop, median by week/ }).querySelector('path')
  assert.equal(path?.getAttribute('d')?.match(/[ML]/g)?.join(''), 'MMLLL')
})

test('the ones that are not in production yet are counted apart', async () => {
  const fresh = [1, 2].map((number) => node(number, 5, [4], { mergedAt: ago(1) }))
  const page = await pageOf({ merged: { shop: [...several(3, 1, 2), ...fresh] } }, { product: 'shop' })
  assert.match(wordsOf(under(page, 'Where the time goes')), /3 changes, so few that .* 2 more are not in production yet or had no approval\.$/)
})

test('what could not be read says so, and leaves the rest', async () => {
  const none = await pageOf({ fails: () => true }, { product: 'shop' })
  assert.match(wordsOf(getByRole(under(none, 'Where the time goes'), 'listitem')), /^ShopNo data\. GitHub answered with an error/)
  for (const section of ['From approved to merged', STUCK]) assert.match(wordsOf(under(none, section)), /No data for ShopGitHub answered/)

  const partly = await pageOf({ merged: { shop: weeks(6, 2) }, fails: (asked) => asked.includes('/actions/') }, { product: 'shop' })
  assert.match(wordsOf(getByRole(under(partly, 'Where the time goes'), 'listitem')), /^ShopNo data\. GitHub answered with an error/)
  assert.match(card(partly, 'From approved to merged', 'Shop'), /^ShopSlower/)
})

test('the copilot is told when there are too few changes, and never invents a time', async () => {
  await github({ merged: { shop: several(3, 1, 2) } })
  const [shop, studio] = JSON.parse((await portalData(team(), [])).now).products
  const { merged, readyToProduction, approvedToMerged } = shop.howLongChangesTake
  assert.deepEqual([merged, readyToProduction.pullRequests, approvedToMerged.comparedWithBefore], [3, 3, 'Too few to tell'])
  assert.equal(approvedToMerged.medianByWeek.at(-1).median, 'Too few to tell')
  assert.deepEqual([approvedToMerged.inTheLastDays.median, approvedToMerged.inTheWeeksBefore], ['2 h', null])
  assert.equal(studio.howLongChangesTake.readyToProduction, null)
  assert.deepEqual(shop.approvedAndStillOpen, { total: 0, approvedOverADayAgo: 0, whyTheyAreStillOpen: [], oldestApproval: [] })
})
