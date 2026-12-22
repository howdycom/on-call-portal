// @vitest-environment jsdom
import { getAllByRole, getByRole, getByText, queryByRole, queryByText } from '@testing-library/dom'
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import HomePage from '../src/app/page.tsx'
import {
  ago,
  broken,
  endpoint,
  group,
  health,
  ok,
  recovered,
  release,
  releaseInfo,
  stage,
  task,
  team,
} from './support/fixtures.ts'
import { portalKnows, search, serve, under, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')

test('when all is well, the first page says so, with who is on it and the last release', async () => {
  portalKnows()
  const page = await serve(<HomePage {...search({ product: 'studio' })} />)
  assert.equal(wordsOf(getByRole(page, 'heading', { level: 1 })), 'Studio is up, with no problems')
  const card = under(page, 'Studio')
  assert.match(wordsOf(card), /It is up, and nothing is failing\./)
  assert.match(wordsOf(card), /Last release4 h agoNext releaseWith the next mergeWaiting to shipNothing$/)
  assert.match(wordsOf(under(page, 'Who is on it this week')), /On call.*Ana Paz.*ReleasesCaro Sosa.*BackupBeto RuizYou/)
  assert.match(wordsOf(under(page, 'Needs attention')), /Nothing needs attention.*all look fine/)
  assert.ok(!queryByRole(page, 'heading', { name: 'Not checked' }))
  assert.equal(getByRole(page, 'link', { name: 'Health' }).getAttribute('href'), '/health?product=studio')
})

test('what is wrong, what was fixed and what is not checked each have their own place', async () => {
  const slow = releaseInfo({
    releases: [release({ result: 'failure', finishedAt: ago(1) }), release({ id: 'r2', finishedAt: null })],
    waiting: { total: 3, oldestAt: ago(9), changes: [], url: 'https://github.test/compare' },
    lock: { locked: true, detail: 'Paused', url: null },
  })
  
  portalKnows({
    health: (id) =>
      id === 'studio'
        ? health({ endpoints: ok([endpoint({ up: false, note: 'Answered 503' })]) })
        : health({ services: ok([recovered({ product: id })]) }),
    releases: (id) => (id === 'shop' ? broken('GitHub does not answer') : ok(id === 'studio' ? slow : releaseInfo())),
    stage: (id) =>
      id === 'studio'
        ? ok(stage({ opensAt: '2026-12-22T19:00:00Z' }))
        : id === 'finder'
          ? ok(stage({ state: 'running', badge: 'Deploying', pausesMerges: true }))
          : broken('GitHub does not answer'),
    slack: ok([group({ product: 'shop' }), group({ product: 'studio', key: 'sentry-2' })]),
  })
  const page = await serve(<HomePage {...search()} />)
  assert.equal(wordsOf(getByRole(page, 'heading', { level: 1 })), 'Studio is not answering')
  assert.match(wordsOf(under(page, 'Shop')), /No release data.*Server errors and workers are not checked/)
  assert.match(
    wordsOf(under(page, 'Studio')),
    /Last releaseNo dataNext releaseTue 22 Dec, 16:00Waiting to ship3 changesMergesPaused/,
  )
  assert.match(wordsOf(under(page, 'Finder')), /Next releaseDeploying.*MergesPaused/)
  const attention = under(page, 'Needs attention')
  assert.equal(getAllByRole(attention, 'heading', { level: 3 }).length, 2)
  assert.match(wordsOf(attention), /Also in Slack: 2 alerts that nobody took yet\./)
  assert.equal(getAllByRole(under(page, 'Recovered in the last 24 hours'), 'heading', { level: 3 }).length, 2)
  assert.match(wordsOf(under(page, 'Not checked')), /Shop: releases.*GitHub does not answer/)
})

test('the alerts are the ones of the product that is shown, and what was not checked is said', async () => {
  portalKnows({
    health: () => health({ tasks: broken('No access') }),
    stage: () => broken('No access'),
    slack: ok([group({ product: 'shop' })]),
  })
  const page = await serve(<HomePage {...search({ product: 'studio' })} />)
  const attention = under(page, 'Needs attention')
  assert.ok(getByText(attention, 'No problems in what was checked'))
  assert.ok(!queryByText(attention, /Slack/))
  assert.match(wordsOf(under(page, 'Studio')), /Next releaseNo data/)
})

test('without a rotation, somebody has to set it', async () => {
  portalKnows({ state: team({ rotations: [] }), health: () => health({ tasks: ok([task({ failingStreak: 4 })]) }) })
  const page = await serve(<HomePage {...search({ product: 'studio' })} />)
  assert.match(wordsOf(under(page, 'Who is on it this week')), /Nobody is on call.*A lead has to set the rotation in the schedule/)
  assert.match(wordsOf(under(page, 'Needs attention')), /The thumbnail task keeps failing/)
})

test('alerts that somebody took are counted apart, and an old copy of Slack says from when it is', async () => {
  const taken = group({ key: 'a', eyes: ['UANA00001'] })
  portalKnows({ slack: ok([taken, group({ key: 'b' })], 'Slack is limiting.') })
  const both = wordsOf(under(await serve(<HomePage {...search()} />), 'Needs attention'))
  assert.match(both, /In Slack, at Tue 22 Dec, 10:59: 1 alert that nobody took yet and 1 alert already taken\./)
  portalKnows({ slack: ok([taken]) })
  const one = wordsOf(under(await serve(<HomePage {...search()} />), 'Needs attention'))
  assert.match(one, /Also in Slack: 1 alert already taken\./)
  portalKnows({ slack: broken('Slack refused the token.') })
  const none = wordsOf(under(await serve(<HomePage {...search()} />), 'Needs attention'))
  assert.match(none, /It is not known who is already on each problem\. Slack refused the token\./)
})
