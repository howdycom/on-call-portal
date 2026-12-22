// @vitest-environment jsdom
import { getAllByRole, getByRole } from '@testing-library/dom'
import assert from 'node:assert/strict'
import { beforeEach, test, vi } from 'vitest'
import GuidePage from '../src/app/on-call/guide/page.tsx'
import { team } from './support/fixtures.ts'
import { portalKnows, serve, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')
const address = vi.hoisted(() => ({ search: new URLSearchParams() }))
vi.mock('next/navigation', () => ({ useSearchParams: () => address.search }))

const topic = async (id: string) => {
  address.search = new URLSearchParams({ topic: id })
  const page = await serve(<GuidePage />)
  return page.querySelector('.pane') as HTMLElement
}
beforeEach(() => portalKnows())

test('the guide opens with what being on call means and who has it', async () => {
  const pane = await topic('')
  assert.match(wordsOf(pane), /What being on call meansAPAna PazOn call/)
  assert.match(wordsOf(await topic('releases')), /What running the releases meansCSCaro SosaReleases/)
})

test('each case says who leads it, where it is seen and what to do', async () => {
  const pane = await topic('release-failed')
  assert.match(wordsOf(pane), /Caro SosaReleasesYou see it in#shop-alerts/)
  assert.ok(getAllByRole(pane, 'listitem').length > 1)
  assert.doesNotMatch(wordsOf(await topic('data-exposed')), /You see it in/)
})

test('the reference has the channels, who to ask and the runbooks of each product', async () => {
  assert.match(wordsOf(await topic('channels')), /#shop-alerts/)
  assert.match(wordsOf(await topic('help')), /Whoever built it\. The pull request says who\./)
  assert.equal(getAllByRole(await topic('runbooks'), 'heading', { level: 3 }).length, 3)
})

test('without a rotation the guide names nobody', async () => {
  portalKnows({ state: team({ rotations: [] }) })
  assert.doesNotMatch(wordsOf(await topic('on-call')), /Ana Paz/)
  assert.equal(getByRole(document.body, 'link', { name: 'Guide' }).getAttribute('aria-current'), 'page')
})
