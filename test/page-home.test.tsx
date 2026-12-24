// @vitest-environment jsdom
import { getAllByRole, getByRole, getByText, queryByRole, queryByText } from '@testing-library/dom'
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import HomePage from '../src/app/page.tsx'
import { writeDisk } from '../src/lib/cache.ts'
import {
  ago,
  broken,
  endpoint,
  group,
  health,
  NOW,
  ok,
  recovered,
  release,
  releaseInfo,
  stage,
  task,
  team,
} from './support/fixtures.ts'
import { forget, portalKnows, search, serve, under, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')

/** Datadog has one monitor of Finder that fails, and Sentry does not let the portal in. */
const direct = (address: string) => {
  const { host } = new URL(address)
  if (host === 'sentry.io') return Response.json({ detail: 'Forbidden' }, { status: 403 })
  if (host !== 'api.datadoghq.com') return null
  const query = new URL(address).searchParams.get('query') ?? ''
  const at = Date.parse('2026-12-22T13:00:00Z') / 1000
  const failing = { monitor_id: 7, monitor_name: 'Searches wait in line', group: 'total', status: 'Alert' }
  const groups = query.includes('finder') ? [{ ...failing, last_triggered_ts: at, last_nodata_ts: 0 }] : []
  return Response.json({ groups, metadata: { page_count: 1 } })
}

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

  // The checks find nothing, but Datadog has a monitor that fails: that is never next to “nothing is failing”.
  forget()
  connect(NOW, direct)
  const failing = await serve(<HomePage {...search({ product: 'finder' })} />)
  assert.equal(wordsOf(getByRole(failing, 'heading', { level: 1 })), 'Finder is up, with 1 failing monitor')
  const finder = under(failing, 'Finder')
  assert.match(wordsOf(finder), /It is up\. 1 monitor is failing in Datadog\./)
  assert.equal(getByRole(finder, 'link', { name: /Needs a look/ }).getAttribute('href'), '/on-call#slack')
  const attention = wordsOf(under(failing, 'Needs attention'))
  assert.match(attention, /1 to look at, and nobody said they are on it“Searches wait in line”, in Finder: failing for 1 h\. See it/)
  assert.match(attention, /The portal cannot see the errors in Sentry\./)

  const calm = await serve(<HomePage {...search({ product: 'studio' })} />)
  assert.match(wordsOf(under(calm, 'Needs attention')), /No problems in what was checked.*cannot see the errors in Sentry/)

  // Datadog and then Sentry stop answering. The copy from before had no problems, and that does not mean that all is well now.
  for (const [host, key, name] of [
    ['api.datadoghq.com', 'datadog-monitors', 'Datadog'],
    ['sentry.io', 'sentry-errors', 'Sentry'],
  ] as const) {
    forget()
    await writeDisk(key, { data: [], at: NOW - 2 * 60_000 })
    connect(NOW, (address: string) => {
      const from = new URL(address).host
      if (from === host) return new Response('', { status: 503 })
      return from === 'sentry.io' ? Response.json([]) : Response.json({ groups: [], metadata: { page_count: 1 } })
    })
    const attention = async () => wordsOf(under(await serve(<HomePage {...search({ product: 'studio' })} />), 'Needs attention'))
    // The first visit has the copy, and the portal asks again behind it.
    assert.match(await attention(), /Nothing needs attention/)
    const later = await vi.waitUntil(async () => {
      const words = await attention()
      return words.includes('Nothing needs attention') ? null : words
    })
    assert.match(later, /No problems in what was checkedSome parts were not checked now\. They are listed below\./)
    assert.match(later, new RegExp(`What is in ${name} is a copy from Tue 22 Dec, 10:58\\.$`))
  }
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
  assert.match(wordsOf(attention), /2 more to look at, and nobody said they are on themFirst, “Cannot read the profile”, in Shop\. See the 2/)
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

test('what nobody took is said, what somebody has is not, and an old copy of Slack says from when it is', async () => {
  const attention = async () => wordsOf(under(await serve(<HomePage {...search()} />), 'Needs attention'))
  const taken = group({ key: 'a', eyes: ['UANA00001'] })
  portalKnows({ slack: ok([taken, group({ key: 'b' })], 'Slack is limiting.') })
  const both = await attention()
  assert.match(both, /1 to look at, and nobody said they are on it.*What is in Slack is a copy from Tue 22 Dec, 10:59\./)
  assert.doesNotMatch(both, /Nothing needs attention|No problems/)
  portalKnows({ slack: ok([taken]) })
  assert.doesNotMatch(await attention(), /to look at/)
  portalKnows({ slack: broken('Slack refused the token.') })
  assert.match(await attention(), /It is not known who is already on each problem\. Slack refused the token\./)
})
