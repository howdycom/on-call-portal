// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { getByRole, queryAllByRole, queryByRole } from '@testing-library/dom'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { zipOf } from '../demo/company.mjs'
import { connect } from '../demo/network.mjs'
import OpenPage from '../src/app/pulls/open/page.tsx'
import QueuePage from '../src/app/pulls/page.tsx'
import { MergeQueues } from '../src/components/merge-queue.tsx'
import { PRODUCTS, productOf } from '../src/lib/config.ts'
import { ago, NOW } from './support/fixtures.ts'
import { search, serve, under, wordsOf } from './support/pages.tsx'
import { githubQueue, labeled, queueNode } from './support/queue.ts'

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.stubEnv('GITHUB_TOKEN', 'token')
  await rm('.cache', { recursive: true, force: true })
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
})
afterEach(() => void vi.useRealTimers())

const folds = (card: HTMLElement) => [...card.querySelectorAll('details')].map((fold) => [wordsOf(fold.querySelector('summary')), fold.open])
const items = (list: Element) => [...list.querySelectorAll('li')].map(wordsOf)

test('the page says which one has the turn, what comes next and what is passed over, for each product with a queue', async () => {
  connect(NOW)
  const page = await serve(<MergeQueues products={PRODUCTS} now={NOW} />)
  assert.deepEqual(
    queryAllByRole(page, 'heading', { level: 3 }).map(wordsOf),
    ['Shop', 'Finder'],
  )

  const shop = under(page, 'Shop')
  assert.match(wordsOf(shop), /Merges are paused while release #\d+ is open\. See why.*Nobody has the turn right now\./)
  const [first, rest] = shop.querySelectorAll('ol')
  assert.deepEqual(
    items(first as Element).map((item) => item.replace(/^(\d).*\. (.+)$/, '$1 $2')),
    ['1 Label: bug', '2 Label: checkout', '3 Has a ticket', '4 Has a ticket', '5 No ticket'],
  )
  assert.equal(rest?.start, 6)
  assert.deepEqual(folds(shop), [
    ['2 more after these', false],
    ['2 pull requests marked as ready but passed over', false],
  ])
  assert.match(wordsOf(shop), /Failed: End-to-end tests/)
  assert.match(wordsOf(shop), /Merge conflict/)

  const finder = under(page, 'Finder')
  assert.match(wordsOf(finder), /Has the turn\[FND-97\] Rank new products higher#\d+, by \w+\. Started 14 min ago/)
  assert.deepEqual(folds(finder), [['1 pull request marked as ready but passed over', false]])
  assert.ok(!wordsOf(finder).includes('paused'))
})

test('what is not known about the one with the turn is left out', async () => {
  const turn = queueNode(5, { labels: ['merge-queue: processing'], author: null })
  connect(NOW, githubQueue({ pages: [[turn]] }).answer)
  const page = await serve(<MergeQueues products={[productOf('shop')]} now={NOW} />)
  assert.match(wordsOf(under(page, 'Shop')), /Has the turnChange 5#5\.$/)
  assert.equal(page.querySelectorAll('ol, details').length, 0)
})

test('an empty queue, one that could not be read, and no queue at all', async () => {
  const empty = githubQueue({ pages: [[]] }).answer
  connect(NOW, (address, init) => {
    const body = String(init?.body ?? '')
    if (body.includes('merge-queue-state') && body.includes('"name":"finder"')) return new Response('', { status: 500 })
    return empty(address, init)
  })
  const page = await serve(<MergeQueues products={PRODUCTS} now={NOW} />)
  assert.match(wordsOf(under(page, 'Shop')), /Nothing is waiting to merge\.$/)
  assert.match(wordsOf(page), /No data for the merge queue of FinderGitHub/)
  const none = await serve(<QueuePage {...search({ product: 'studio' })} />)
  assert.match(wordsOf(none), /Studio has no merge queueSee its open pull requests\./)
  assert.equal(getByRole(none, 'link', { name: 'open pull requests' }).getAttribute('href'), '/pulls/open?product=studio')
  assert.equal(queryByRole(none, 'heading', { name: 'Merge queue' }), null)
  assert.ok(under(await serve(<QueuePage {...search()} />), 'Merge queue'))
})

test('the links to the open pull requests from before they had their tab keep their filters', async () => {
  const goesTo = async (params: Record<string, string | string[]>) => {
    const answer = await QueuePage(search(params)).catch((error: { digest: string }) => error.digest.split(';')[2])
    return typeof answer === 'string' ? answer : 'the queue'
  }
  assert.equal(await goesTo({ product: 'shop', waiting: 'review', all: '1' }), '/pulls/open?product=shop&waiting=review&all=1')
  assert.equal(await goesTo({ waiting: 'merge' }), '/pulls/open?waiting=merge')
  assert.equal(await goesTo({ all: '1', product: 'other', next: 'https://evil.example' }), '/pulls/open?all=1')
  assert.equal(await goesTo({ waiting: ['review', 'merge'] }), '/pulls/open')
  assert.equal(await goesTo({ product: 'shop' }), 'the queue')
  assert.equal(await goesTo({}), 'the queue')
})

test('a pause with nowhere to read about it has no link', async () => {
  const lock = { context: 'deploy-lock', state: 'pending', description: 'Fixing the deploy', target_url: null }
  const queue = githubQueue({ pages: [[queueNode(5, { events: [labeled('bug', 1)] })]], lastMergeAt: ago(1) }).answer
  connect(NOW, (address, init) => (address.includes('/status') ? Response.json({ statuses: [lock] }) : queue(address, init)))
  const page = await serve(<MergeQueues products={[productOf('finder')]} now={NOW} />)
  const card = under(page, 'Finder')
  assert.match(wordsOf(card), /Fixing the deploy\./)
  assert.equal(queryByRole(card, 'link', { name: 'See why' }), null)
  assert.equal(getByRole(card, 'link', { name: /Change 5/ }).getAttribute('href'), 'https://github.test/pull/5')
})

test('without a queue, the pause is said next to the pull requests that wait for it', async () => {
  const lock = { release: 'v9', locked: true, since: ago(1), until: null, run_url: null }
  connect(NOW, (address) => {
    if (address.includes('name=deploy-lock')) return Response.json({ artifacts: [{ id: 9, created_at: ago(1), expired: false }] })
    return address.endsWith('/artifacts/9/zip') ? new Response(new Uint8Array(zipOf('lock.json', JSON.stringify(lock)))) : null
  })
  const page = await serve(<OpenPage {...search({ product: 'studio' })} />)
  const list = under(page, 'Longest open')
  assert.match(wordsOf(list), /Studio: The merge queue is paused by a release\./)
  assert.equal(queryByRole(list, 'link', { name: 'See why' }), null)
})

test('the queue is shown without its pauses when the releases could not be read', async () => {
  const queue = githubQueue({ pages: [[queueNode(5)]] }).answer
  connect(NOW, (address, init) => queue(address, init) ?? new Response('', { status: 500 }))
  const card = under(await serve(<QueuePage {...search({ product: 'shop' })} />), 'Shop')
  assert.match(wordsOf(card), /Change 5/)
  assert.doesNotMatch(wordsOf(card), /paused/)
})
