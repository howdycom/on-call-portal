// @vitest-environment jsdom
import { getAllByRole, getByRole, getByText, queryByRole } from '@testing-library/dom'
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import OnCallPage from '../src/app/on-call/page.tsx'
import { productOf } from '../src/lib/config.ts'
import { broken, endpoint, group, health, NOW, ok, release, releaseInfo, task, team } from './support/fixtures.ts'
import { portalKnows, serve, under, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')

test('a calm week says who is on call, until when, and what else to watch', async () => {
  portalKnows()
  const page = await serve(<OnCallPage />)
  assert.match(wordsOf(page), /One team for Shop, Studio and Finder, until Mon 28 Dec, 09:00, Buenos Aires time\./)
  assert.match(wordsOf(page), /Next: Beto Ruiz, Mon 28 Dec, 09:00/)
  const now = under(page, 'Nothing to look at now')
  assert.match(wordsOf(now), /Ana Paz looks first\..*No problems in what was checked/)
  assert.match(wordsOf(now), /Shop, not checked: server errors and workers/)
  assert.ok(getByText(under(page, 'Other alerts in Slack'), 'No other alerts are open'))
  assert.match(wordsOf(under(page, 'Next releases')), /Caro Sosa runs them\./)
  const other = under(page, 'Is it something else?')
  assert.match(wordsOf(other), /The portal does not show what people write\. Also watch/)
  assert.equal(
    getByRole(other, 'link', { name: 'Support reports a bug' }).getAttribute('href'),
    '/on-call/guide?topic=support-bug',
  )
  assert.equal(getByRole(page, 'link', { name: 'Now' }).getAttribute('aria-current'), 'page')
})

test('each problem says who has it, whether it was taken, and what to do', async () => {
  const about = (part: string, over: object = {}) => group({ key: part, names: [part], ...over })
  portalKnows({
    health: (id) =>
      id === 'studio'
        ? health({
            tasks: ok([
              task({ name: 'studio-thumbnails', failingStreak: 4 }),
              task({ name: 'studio-untaken', failingStreak: 4, streakCapped: true, streakSince: '2026-12-20T14:00:00Z' }),
            ]),
          })
        : health(),
    releases: (id) =>
      ok(releaseInfo({ product: id, releases: id === 'studio' ? [release({ result: 'failure' }), release({ id: 'r0' })] : [release()] })),
    slack: ok([
      about('studio-thumbnails', { eyes: ['UANA00001'] }),
      group({ key: 'a', title: 'Taken by Beto', product: 'studio', eyes: ['UBETO0001'], replies: 1 }, 3),
      group({ key: 'b', title: 'Taken by a stranger', eyes: ['USTRANGER'] }),
      group({ key: 'c', title: 'Not taken' }),
      group({ key: 'd', title: 'Closed', checks: ['UANA00001'] }),
    ]),
  })
  const page = await serve(<OnCallPage />)
  const enrich = under(page, /thumbnail/)
  assert.match(wordsOf(enrich), /Ana PazOn callOn it/)
  assert.match(wordsOf(enrich), /What to do/)
  assert.match(wordsOf(under(page, /untaken/)), /Started over 2 days ago.*No alert in Slack/)
  assert.match(wordsOf(under(page, /release failed/)), /Caro SosaReleases/)

  const alerts = under(page, 'Other alerts in Slack')
  assert.deepEqual(
    getAllByRole(alerts, 'heading', { level: 3 }).map(wordsOf),
    ['Not taken', 'Taken by Beto', 'Taken by a stranger'],
  )
  assert.match(wordsOf(alerts), /3 times1 replyBeto Ruiz is looking/)
  assert.match(wordsOf(alerts), /Somebody else is looking/)
  assert.match(wordsOf(alerts), /1 more alert is closed\./)
})

test('when Slack does not answer, the portal says that it does not know who is on each alert', async () => {
  portalKnows({ slack: broken('Slack refused the token.'), health: () => health({ endpoints: ok([endpoint({ up: false })]) }) })
  const page = await serve(<OnCallPage />)
  assert.match(wordsOf(under(page, 'Other alerts in Slack')), /cannot see who is on each alertSlack refused the token\./)
  assert.match(wordsOf(under(page, 'Is it something else?')), /The portal does not read Slack\. Also watch.*#shop-alerts/)
  assert.ok(!queryByRole(page, 'heading', { name: 'Nothing to look at now' }))
})

test('an old copy of Slack is told as old', async () => {
  const failing = { tasks: ok([task({ failingStreak: 4 })]) }
  const taken = group({ key: 'x', names: ['studio-thumbnails'], eyes: ['UANA00001'] })
  portalKnows({ health: () => health(failing), slack: { ...ok([taken, group()]), at: NOW - 20 * 60_000 } })
  const recent = await serve(<OnCallPage />)
  assert.match(wordsOf(recent), /On it at 10:40/)
  assert.match(wordsOf(recent), /This is a copy from Tue 22 Dec, 10:40The portal is bringing it up to date\./)

  portalKnows({ health: () => health(failing), slack: { ...ok([taken], 'Slack is limiting.'), at: NOW - 13 * 3_600_000 } })
  const old = await serve(<OnCallPage />)
  assert.match(wordsOf(old), /On it at Mon 21 Dec, 22:00/)
  assert.match(wordsOf(old), /Slack is limiting\.No other alerts are open/)
})

test('without a rotation nobody is named, and what could not be refreshed is said', async () => {
  portalKnows({
    state: team({ rotations: [] }),
    health: () => health({ endpoints: ok([endpoint({ up: false })], 'No access.') }),
  })
  const page = await serve(<OnCallPage />)
  assert.match(wordsOf(page), /One team for Shop, Studio and Finder\./)
  assert.match(wordsOf(page), /Some of this is out of dateThe oldest part is from Tue 22 Dec, 10:59\. No access\./)
  assert.match(wordsOf(page), /Nobody is on call/)
  assert.ok(!queryByRole(page, 'article'))
})

test('an order that no lead confirmed, or with somebody who left, is said', async () => {
  portalKnows({ state: team({ confirmed: false, people: team().people.slice(1) }), email: null })
  const page = await serve(<OnCallPage />)
  assert.match(wordsOf(page), /On callNobodyFirst to look/)
  assert.match(wordsOf(page), /A lead still has to confirm this order in the schedule/)
})

test('once every product is checked, a calm week has nothing left out', async () => {
  vi.spyOn(productOf('shop'), 'missing', 'get').mockReturnValue(null)
  portalKnows()
  const page = await serve(<OnCallPage />)
  assert.doesNotMatch(wordsOf(under(page, 'Nothing to look at now')), /not checked/)
})
