// @vitest-environment jsdom
import { getAllByRole, getByRole, getByText, queryByRole } from '@testing-library/dom'
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import ReleasesPage from '../src/app/releases/page.tsx'
import type { PullAnswer, WaitingChange } from '../src/lib/types.ts'
import { ago, broken, ok, release, releaseInfo, stage, team } from './support/fixtures.ts'
import { portalKnows, search, serve, under, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')

const change = (sha: string): WaitingChange => ({ sha, title: `Change ${sha}`, author: 'beto', at: ago(9), url: 'https://github.test' })
const rowOf = (page: HTMLElement, name: string) =>
  wordsOf(getAllByRole(page, 'link', { name }).flatMap((link) => link.closest('tr') ?? [])[0])

test('a product up to date shows what is in production and who runs its releases', async () => {
  portalKnows()
  const page = await serve(<ReleasesPage {...search({ product: 'studio' })} />)
  const next = under(page, 'Next release')
  assert.match(wordsOf(next), /Caro SosaRuns them this week.*Nothing in progressNo release is in progress/)
  const product = getByText(page, 'In production').closest('section') as HTMLElement
  assert.match(wordsOf(product), /Merges open.*In productionv1Since Tue 22 Dec, 07:00/)
  assert.match(wordsOf(product), /Waiting to shipNothingProduction is up to dateReleases, 14 days1None failedRelease duration1 h/)
  assert.match(rowOf(page, 'v1'), /^v1Released5 h ago1 hana$/)
  assert.ok(getByRole(page, 'img', { name: 'Studio releases, listed in the tables below' }))
})

test('releases that fail, that go on and that nobody started by hand are told apart', async () => {
  portalKnows({
    releases: (id) => {
      if (id === 'shop') return broken('GitHub does not answer')
      if (id === 'finder') {
        return ok(
          releaseInfo({
            product: id,
            releases: [],
            waiting: { total: 1, oldestAt: ago(9), changes: [change('one')], url: 'https://github.test/compare' },
            lock: { locked: true, detail: 'Paused', url: null },
          }),
        )
      }
      return ok(
        releaseInfo({
          releases: [
            release({ id: '4', label: 'v4', result: 'running', startedAt: ago(1), finishedAt: null, by: null }),
            release({ id: '3', label: 'v3', result: 'failure', startedAt: ago(2), finishedAt: ago(2) }),
            release({ id: '2', label: 'v2', startKnown: false, startedAt: ago(20), finishedAt: null }),
            release({ id: '1', label: 'v1', startKnown: false, startedAt: ago(900), finishedAt: ago(900) }),
          ],
          failedAttempts: [release({ id: '0', label: 'v0', result: 'failure', startedAt: ago(30) })],
          waiting: { total: 40, oldestAt: ago(9), changes: [change('one'), change('two')], url: 'https://github.test/compare' },
        }),
      )
    },
    stage: (id) => {
      if (id === 'shop') return broken('GitHub does not answer')
      if (id === 'finder') return ok(stage({ product: id }))
      const steps = [
        { label: 'Announced', state: 'done' as const },
        { label: 'Go / No-Go', state: 'current' as const },
        { label: 'Live', state: 'todo' as const },
      ]
      const link = { label: 'Open the run', url: 'https://run.test' }
      return ok(stage({ state: 'running', badge: 'Deploying', since: ago(1), pausesMerges: true, steps, link }))
    },
    state: team({ rotations: [] }),
  })
  const page = await serve(<ReleasesPage {...search()} />)
  const next = wordsOf(under(page, 'Next releases'))
  assert.match(next, /ShopNo dataIts next release could not be readGitHub does not answer/)
  assert.match(next, /Announced, doneGo \/ No-Go, nowLive, to doSince 1 h agoOpen the run/)

  assert.equal(getByRole(page, 'link', { name: 'Merges paused' }).getAttribute('href'), 'https://run.test')
  assert.match(rowOf(page, 'v4'), /In progress1 h agoNot finishedAutomatic$/)
  assert.match(rowOf(page, 'v1'), /Not known/)
  const all = wordsOf(page)
  assert.match(all, /A release is in progressReleases, 14 days12 failedRelease durationNo data/)
  assert.match(all, /See the 40 changes waiting to ship.*Change one9 h ago.*See all 40 on GitHub/)
  assert.match(all, /Merges pausedIn productionNo dataWaiting to ship1 changeOldest merged 9 h ago/)
  assert.match(all, /See the change waiting to shipChange one/)
  assert.match(all, /ShopNo data for releasesGitHub does not answer/)
})

const answer = (over: Partial<PullAnswer> = {}): PullAnswer => ({
  product: 'studio',
  number: 12,
  title: 'Add a filter',
  url: 'https://github.test/pull/12',
  author: 'beto',
  state: 'live',
  badge: 'In production',
  detail: 'It went out today.',
  link: { label: 'Open the release', url: 'https://github.test/v1' },
  updatedAt: ago(1),
  ...over,
})

test('a pull request is looked up in every product, with the newest first', async () => {
  portalKnows({
    pull: (id) => {
      if (id === 'shop') return broken('GitHub does not answer')
      return ok(
        id === 'studio' ? answer({ updatedAt: ago(9) }) : answer({ product: id, title: 'Newer', author: null, link: null }),
      )
    },
  })
  const page = await serve(<ReleasesPage {...search({ pr: ' 12 ' })} />)
  const found = wordsOf(under(page, 'Find a pull request'))
  assert.match(found, /NewerIt went out today\.Finder #12.*Add a filterIt went out today\.Studio #12, by betoOpen the release/)
  assert.match(found, /No data for pull requests in ShopGitHub does not answer/)
  assert.equal(getByRole(page, 'link', { name: 'Clear' }).getAttribute('href'), '/releases')
})

test('a search with no answer says why', async () => {
  portalKnows()
  const searched = async (params: Record<string, string | string[]>) =>
    under(await serve(<ReleasesPage {...search(params)} />), 'Find a pull request')
  assert.match(wordsOf(await searched({ pr: '12' })), /There is no pull request #12 in Shop, Studio, Finder\./)
  assert.match(wordsOf(await searched({ pr: 'hello' })), /paste its link from GitHub/)
  const one = await searched({ pr: 'hello', product: 'studio' })
  assert.match(wordsOf(one), /paste its link from GitHub/)
  assert.equal(getByRole(one, 'link', { name: 'Clear' }).getAttribute('href'), '/releases?product=studio')
  const other = { pr: 'https://github.com/acme/shop/pull/12', product: 'studio' }
  assert.match(wordsOf(await searched(other)), /That link is from another product/)
  assert.ok(!queryByRole(await searched({ pr: ['1', '2'] }), 'link', { name: 'Clear' }))
})

test('a stopped release shows where, and releases close together share a mark', async () => {
  const steps = [{ label: 'Checks', state: 'blocked' as const }]
  portalKnows({
    releases: () => ok(releaseInfo({ releases: [release(), release({ id: 'r0', startedAt: ago(6) })] })),
    stage: (id) =>
      id === 'shop' ? broken('No access') : ok(stage({ product: id, state: id === 'studio' ? 'failed' : 'blocked', steps })),
  })
  const page = await serve(<ReleasesPage {...search()} />)
  assert.match(wordsOf(under(page, 'Next releases')), /Checks, stopped here.*Checks, stopped here/)
  assert.deepEqual([page.querySelectorAll('.step .icon-danger').length, page.querySelectorAll('.step .icon-warn').length], [1, 1])
  const mark = page.querySelector<HTMLElement>('.lane-hit')
  assert.deepEqual([mark?.dataset.tip, mark?.dataset.tipLabel], ['2 released', 'Tue 22 Dec, 05:00 to 06:00'])
})
