// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { getAllByRole, getByRole, queryByRole } from '@testing-library/dom'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import RepairsPage from '../src/app/pulls/repairs/page.tsx'
import { ago, NOW } from './support/fixtures.ts'
import { search, serve, under, wordsOf } from './support/pages.tsx'
import { BOT, githubQueue, repairNode, triedNode } from './support/queue.ts'

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.stubEnv('GITHUB_TOKEN', 'token')
})
afterEach(() => void vi.useRealTimers())

async function pageWith(repaired: { open?: object[]; closed?: object[]; tried?: object[] }) {
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
  await rm('.cache', { recursive: true, force: true })
  connect(NOW, githubQueue({ repaired }).answer)
  return serve(<RepairsPage {...search()} />)
}

const put = (hours: number, held = true): { put: [string, number, string][] } => ({
  put: [...(held ? [['do not merge', hours, BOT] as [string, number, string]] : []), ['queue repaired', hours, BOT]],
})
const merged = (hours: number) => ({ state: 'MERGED', mergedAt: ago(hours) })
const items = (list: Element | null | undefined) => [...(list?.querySelectorAll('li') ?? [])].map(wordsOf)
const stats = (page: HTMLElement) => [...page.querySelectorAll('.stat')].map((stat) => [...stat.children].map(wordsOf))
const tabs = (page: HTMLElement) => getAllByRole(getByRole(page, 'navigation', { name: 'Pull requests' }), 'link')

test('the results of the bot, what waits for a person and what was merged', async () => {
  const page = await pageWith({
    open: [repairNode(1, put(5)), repairNode(2, { ...put(50), mergeable: 'CONFLICTING' }), repairNode(3, { put: [], author: null })],
    closed: [
      repairNode(4, { ...put(40), ...merged(30) }),
      repairNode(5, { ...put(30, false), ...merged(10) }),
      repairNode(6, { ...put(60), state: 'CLOSED' }),
      repairNode(7, { ...put(60), ...merged(50), approvals: [['beto', 55]] }),
    ],
    tried: [triedNode(['This was the only automatic attempt for this pull request.', 9])],
  })
  assert.match(wordsOf(page), /The bot repaired 6 of 7 in the last 14 days, and 3 of them are merged\./)
  assert.deepEqual(stats(page), [
    ['Repaired', '6 of 7', '1 it could not repair'],
    ['Merged', '3', '1 without being held'],
    ['Wait for a person', '3', 'The oldest, repaired 2 days ago'],
    ['Repaired to merged', '10 h', 'Median'],
  ])
  assert.deepEqual(items(under(page, 'Wait for a person')), [
    'Change 3Shop #3. Held by the label do not merge',
    'Change 2Shop #2, by ana. Repaired 2 days ago. Merge conflict',
    'Change 1Shop #1, by ana. Repaired 5 h ago. Only needs to be read',
  ])
  const done = under(page, 'Merged after a repair')
  assert.deepEqual(items(done), [
    'Change 5Shop #5, by ana. Merged 10 h ago, 20 h after the repair. Not held',
    'Change 4Shop #4, by ana. Merged 30 h ago, 10 h after the repair. Held for review',
    'Change 7Shop #7, by ana. Merged 2 days ago, 10 h after the repair. Held, then approved',
  ])
  assert.match(wordsOf(done), /1 more was closed without a merge\.$/)
  assert.equal(getByRole(done, 'link', { name: 'Change 5' }).getAttribute('href'), 'https://github.test/pull/5')
  assert.ok(getByRole(page, 'button', { name: 'Refresh' }))
})

test('the tabs say how many wait, and keep the product that was chosen', async () => {
  const page = await pageWith({ open: [repairNode(1), repairNode(2)] })
  assert.deepEqual(
    tabs(page).map((tab) => [wordsOf(tab), tab.getAttribute('href'), tab.getAttribute('aria-current')]),
    [
      ['Queue', '/pulls', null],
      ['Repairs 2 waiting for a person', '/pulls/repairs', 'page'],
      ['Open', '/pulls/open', null],
      ['Times', '/pulls/times', null],
    ],
  )
  const studio = await serve(<RepairsPage {...search({ product: 'studio' })} />)
  assert.match(wordsOf(studio), /No bot repairs the pull requests of Studio/)
  assert.equal(queryByRole(studio, 'heading', { level: 2 }), null)
  assert.deepEqual(tabs(studio).map(wordsOf), ['Queue', 'Repairs', 'Open', 'Times'])
  assert.equal(tabs(studio)[3]?.getAttribute('href'), '/pulls/times?product=studio')
})

test('a long list shows the first five, and only one merged is said in singular', async () => {
  const page = await pageWith({
    open: Array.from({ length: 7 }, (_, index) => repairNode(index + 1, put(20 - index))),
    closed: [repairNode(9, { ...put(9), ...merged(8) })],
  })
  assert.match(wordsOf(page), /The bot repaired 8 of 8 in the last 14 days, and 1 of them is merged\./)
  assert.deepEqual(stats(page).slice(0, 2), [
    ['Repaired', '8 of 8', ''],
    ['Merged', '1', ''],
  ])
  const waiting = under(page, 'Wait for a person')
  assert.equal(items(waiting.querySelector('ul')).length, 5)
  const fold = waiting.querySelector('details')
  assert.deepEqual([wordsOf(fold?.querySelector('summary')), fold?.open, items(fold).length], ['2 more', false, 2])
})

test('days without repairs say so', async () => {
  const page = await pageWith({})
  assert.match(wordsOf(page), /The bot did not try to repair any in the last 14 days\./)
  assert.deepEqual(stats(page), [
    ['Repaired', 'None', ''],
    ['Merged', 'None', ''],
    ['Wait for a person', 'None', ''],
    ['Repaired to merged', 'No data', ''],
  ])
  assert.match(wordsOf(under(page, 'Wait for a person')), /Nothing waits for a person\.$/)
  assert.match(wordsOf(under(page, 'Merged after a repair')), /None in the last 14 days\.$/)
})

test('when they could not be read the page says why, and shows no number', async () => {
  ;(globalThis as { __portalCache?: Map<string, unknown> }).__portalCache?.clear()
  await rm('.cache', { recursive: true, force: true })
  connect(NOW, () => new Response('', { status: 500 }))
  const page = await serve(<RepairsPage {...search({ product: 'shop' })} />)
  assert.match(wordsOf(page), /The repaired pull requests could not be read\./)
  assert.match(wordsOf(page), /No data for the repaired pull requests of ShopGitHub/)
  assert.deepEqual([stats(page), page.querySelectorAll('article').length], [[], 0])
  assert.equal(wordsOf(tabs(page)[1]), 'Repairs')
})
