// @vitest-environment jsdom
import { getAllByRole, getByRole, getByText, queryByRole } from '@testing-library/dom'
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import OpenPage from '../src/app/pulls/open/page.tsx'
import { ago, broken, ok, openPull, releaseInfo } from './support/fixtures.ts'
import { portalKnows, search, serve, under, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')

const rows = (page: HTMLElement) => getAllByRole(under(page, 'Longest open'), 'row').slice(1).map(wordsOf)

test('open pull requests go from the oldest to the newest, ten at a time and by who has to act', async () => {
  const many = Array.from({ length: 12 }, (_, index) => openPull({ number: index, title: `Pull ${index}`, readyAt: ago(index * 30) }))
  portalKnows({
    open: (id) =>
      id === 'studio'
        ? ok([...many, openPull({ number: 50, title: 'Held', waiting: 'merge', author: null }), openPull({ number: 60, bot: true })])
        : id === 'shop'
          ? broken('GitHub does not answer')
          : ok([]),
    merged: (id) => (id === 'shop' ? broken('GitHub does not answer') : ok([])),
    releases: (id) =>
      id === 'shop'
        ? broken('GitHub does not answer')
        : ok(
            releaseInfo({
              lock: { locked: true, detail: 'Paused by a release', url: id === 'studio' ? 'https://run.test' : null },
            }),
          ),
  })
  const page = await serve(<OpenPage {...search()} />)
  assert.match(wordsOf(page), /13 pull requests ready and still open, 6 of them for over a week\. Some products could not be read\./)
  assert.ok(getByText(page, /No data for Shop open pull requests/))
  assert.equal(rows(page).length, 10)
  assert.match(rows(page)[0] ?? '', /^Pull 11Studio #11, by betoReviewNeeds review13 days ago/)
  const list = under(page, 'Longest open')
  assert.match(wordsOf(list), /1 pull request opened by bots not listed\..*All 13Review 12Author 0Merge 1/)
  assert.match(wordsOf(list), /Studio: Paused by a release\. See why/)
  assert.equal(getByRole(list, 'link', { name: 'Show all 13' }).getAttribute('href'), '/pulls/open?all=1')

  const every = await serve(<OpenPage {...search({ product: 'studio', all: '1' })} />)
  assert.equal(rows(every).length, 13)
  assert.ok(!queryByRole(every, 'link', { name: /Show all/ }))

  const held = await serve(<OpenPage {...search({ product: 'studio', waiting: 'merge' })} />)
  assert.deepEqual(rows(held).map((row) => row.startsWith('HeldStudio #50Merge')), [true])
  assert.equal(getByRole(held, 'link', { name: 'Merge 1' }).getAttribute('href'), '/pulls/open?product=studio&waiting=merge')
  const nobody = await serve(<OpenPage {...search({ product: 'studio', waiting: 'author' })} />)
  assert.ok(getByText(nobody, 'None are waiting on this right now.'))
  const none = await serve(<OpenPage {...search({ product: 'finder' })} />)
  assert.ok(getByText(none, 'None are ready and open right now.'))
})

test('when nothing could be read, the page says so and shows no list', async () => {
  portalKnows({ open: () => broken('No access'), merged: () => broken('No access'), releases: () => broken('No access') })
  const page = await serve(<OpenPage {...search({ product: 'studio' })} />)
  assert.ok(getByText(page, 'Open pull requests could not be read.'))
  assert.ok(!queryByRole(page, 'heading', { name: 'Longest open' }))
})
