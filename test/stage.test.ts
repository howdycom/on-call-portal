import assert from 'node:assert/strict'
import { test } from 'vitest'
import { productOf } from '../src/lib/config.ts'
import { answerPull, candidateReleases, readPullQuery, type PullFacts } from '../src/lib/pull-answer.ts'
import { readableReason } from '../src/lib/sources/github-client.ts'
import { firstContaining } from '../src/lib/sources/pull-lookup.ts'
import { decisionTime, heldUntil, quietReason, summarizeChecks } from '../src/lib/sources/stages.ts'
import type { ReleaseSettings } from '../src/lib/settings.ts'
import {
  announcedStage,
  pullRequestStage,
  directStage,
  nextWindow,
  type AnnouncedFacts,
  type PullRequestFacts,
  type DirectFacts,
} from '../src/lib/stage.ts'
import { stageFindings } from '../src/lib/status.ts'
import type { Release } from '../src/lib/types.ts'

const NOW = Date.parse('2026-12-22T14:00:00Z')
const [SHOP, STUDIO, FINDER] = [productOf('shop'), productOf('studio'), productOf('finder')]
const STYLE = STUDIO.release as ReleaseSettings<'announced'>
const run = (result: 'success' | 'failure' | 'running', failure: string | null = null) => ({
  result,
  startedAt: '2026-12-22T12:55:22Z',
  sha: '752a7dfdf41132b6889314aa5760406539cf0fc7',
  url: 'https://github.com/run',
  failure,
})
const checks = { passed: 98, running: 0, failed: [], firstFailure: null }
const pull = {
  number: 11879,
  url: 'https://github.com/pull',
  openedAt: '2026-12-22T11:08:58Z',
  sha: '9936815611',
  conflict: false,
  approved: false,
  changesRequested: false,
  checks,
}
const shop = (over: Partial<PullRequestFacts> = {}) =>
  pullRequestStage(SHOP, { deploy: run('success'), pull: null, backport: null, openingFailure: null, ...over }, NOW)

test('the next window skips weekends, late Fridays and the days without releases', () => {
  assert.equal(nextWindow(SHOP, NOW), '2026-12-22T19:00:00.000Z')
  assert.equal(nextWindow(SHOP, Date.parse('2026-12-18T12:00:00Z')), '2026-12-21T11:00:00.000Z')
  assert.equal(nextWindow(STUDIO, Date.parse('2026-12-23T19:30:00Z')), '2026-12-28T11:00:00.000Z')
  assert.equal(nextWindow(FINDER, NOW), null)
})

test('a Shop release says which step it is in and what it needs', () => {
  assert.deepEqual([shop({ pull }).state, shop({ pull }).badge], ['waiting', 'Needs approval'])
  assert.equal(shop({ pull: { ...pull, approved: true } }).badge, 'Ready to merge')
  assert.equal(shop({ pull: { ...pull, conflict: true } }).state, 'blocked')
  assert.equal(shop({ pull: { ...pull, changesRequested: true } }).badge, 'Changes requested')
  assert.match(shop({ pull: { ...pull, checks: { ...checks, running: 4 } } }).detail, /98 of 102 passed/)
  const failing = shop({
    pull: { ...pull, checks: { ...checks, failed: [{ name: 'e2e-tests', required: false }], firstFailure: 'Timed out.' } },
  })
  assert.equal(failing.title, '1 check did not pass on release #11879')
  assert.equal(failing.detail, 'e2e-tests. Timed out. GitHub still lets it merge, so somebody has to decide.')
  assert.deepEqual(
    failing.steps.map((step) => step.state),
    ['done', 'blocked', 'todo', 'todo'],
  )
})

test('a running deploy comes before the next release, and a missing backport stops the next one', () => {
  assert.equal(shop({ deploy: run('running'), pull }).badge, 'Deploying')
  const backport = shop({ backport: { number: 11424, url: 'https://github.com/b', openedAt: '2026-12-11T20:11:00Z' } })
  assert.deepEqual([backport.state, backport.badge, backport.pausesMerges], ['blocked', 'Backport needed', true])
  assert.match(backport.detail, /#11424/)
  assert.equal(shop({ openingFailure: { at: '2026-12-22T11:00:00Z', url: '', reason: null } }).badge, 'Not opened')
  assert.equal(shop({ deploy: run('failure', 'release: No space left.') }).detail, 'release: No space left.')
  assert.deepEqual([shop().state, shop().title], ['idle', 'The next release opens Tue 22 Dec, 16:00'])
})

const studio = (over: Partial<AnnouncedFacts> = {}, now = NOW) =>
  announcedStage(
    STUDIO,
    null,
    {
      frozen: false,
      announcement: null,
      quiet: null,
      approval: null,
      deploy: null,
      held: null,
      gateFailure: null,
      lastReleaseAt: '2026-12-21T14:53:00Z',
      ...over,
    },
    now,
  )
const announcement = {
  at: '2026-12-22T11:10:00Z',
  sha: 'f406086e41',
  url: 'https://github.com/run',
  threadUrl: 'https://slack.com/thread',
  decidesAt: '2026-12-22T13:00:00.000Z',
}

test('a Studio release follows its Go / No-Go', () => {
  const before = Date.parse('2026-12-22T12:00:00Z')
  assert.equal(studio({ announcement }, before).title, 'The release goes out at 10:00 unless somebody objects')
  const held = { until: '2026-12-22T18:00:00.000Z' }
  assert.deepEqual([studio({ announcement, held }).badge, studio({ announcement, held }).state], ['No Go', 'blocked'])
  assert.match(studio({ announcement, held }).detail, /closes at 15:00/)
  assert.equal(studio({ announcement }).badge, 'Not released')
  assert.equal(studio({ frozen: true, announcement }).badge, 'Frozen')
})

test('a product without windows or without a freeze guide says less', () => {
  const said = (guide: string | null, frozen: boolean) =>
    announcedStage(
      { ...STUDIO, windows: [] },
      guide,
      {
        frozen,
        announcement,
        quiet: null,
        approval: null,
        deploy: null,
        held: null,
        gateFailure: null,
        lastReleaseAt: null,
      },
      NOW,
    )
  assert.match(said(null, false).detail, /The next one has no date yet\./)
  assert.equal(said(null, true).link, null)
  assert.equal(said('https://guide.test', true).link?.url, 'https://guide.test')
})

test('an approved Studio release is deploying until it is published, and older news is dropped', () => {
  const approval = { at: '2026-12-22T13:01:00Z', sha: 'f406086e41', url: 'https://github.com/run' }
  assert.equal(studio({ announcement, approval }).badge, 'Deploying')
  assert.equal(studio({ announcement, approval, deploy: run('failure', 'Apply: denied.') }).state, 'failed')
  const published = '2026-12-22T13:20:00Z'
  assert.equal(studio({ announcement, approval, lastReleaseAt: published }).state, 'idle')
  const gateFailure = { at: '2026-12-22T13:05:00Z', url: '', reason: 'Slack refused it.' }
  assert.equal(studio({ gateFailure }).detail, 'Slack refused it.')
  assert.equal(studio({ gateFailure, lastReleaseAt: published }).state, 'idle')
})

test('a Studio window that announced nothing says why', () => {
  const quiet = (reason: 'up-to-date' | 'manual-apply' | 'no-release-day') =>
    studio({ quiet: { at: '2026-12-22T11:07:59Z', reason, url: '' } })
  assert.equal(quiet('up-to-date').detail, 'Production already ran the newest version at the last window, Tue 22 Dec, 08:07.')
  assert.equal(quiet('manual-apply').state, 'blocked')
  assert.equal(quiet('no-release-day').detail, 'The last window fell on a day without releases.')
  const job = (steps: [string, string][]) => [
    {
      id: 1,
      name: 'Announce the production release',
      status: 'completed',
      conclusion: 'success',
      steps: steps.map(([name, conclusion]) => ({ name, status: 'completed', conclusion })),
    },
  ]
  assert.equal(quietReason(job([['Find the production plan check of the pinned release', 'skipped']]), STYLE), 'up-to-date')
  assert.equal(quietReason(job([['Find the production plan check of the pinned release', 'success']]), STYLE), 'manual-apply')
  assert.equal(quietReason(job([['Say that this window has no release', 'success']]), STYLE), 'no-release-day')
})

test('Studio times are read from how its runs start and are named', () => {
  assert.equal(decisionTime('2026-12-22T11:07:59Z', 2), '2026-12-22T13:00:00.000Z')
  assert.equal(heldUntil('production-release-held-50876764804-2300', '2026-12-21T19:08:51Z'), '2026-12-21T23:00:00.000Z')
  assert.equal(heldUntil('production-release-held-50876764804-0030', '2026-12-21T19:08:51Z'), '2026-12-22T00:30:00.000Z')
  assert.equal(heldUntil('production-release-held', '2026-12-21T19:08:51Z'), null)
})

const finder = (over: Partial<DirectFacts> = {}) =>
  directStage(
    FINDER,
    {
      run: run('success'),
      runningStep: null,
      failedAtBuilds: false,
      failuresInARow: 0,
      firstFailureAt: null,
      lock: null,
      ...over,
    },
    NOW,
  )

test('a Finder deploy says where it is, why it failed and for how long', () => {
  const running = finder({ run: run('running'), runningStep: 'Wait for Service Builds', failuresInARow: 4 })
  assert.deepEqual([running.badge, running.detail], ['Building', 'It is waiting for the service builds. The 4 before it failed.'])
  const failed = finder({
    run: run('failure', 'LinkedIn Worker did not build.'),
    failedAtBuilds: true,
    failuresInARow: 4,
    firstFailureAt: '2026-12-18T22:16:07Z',
  })
  assert.deepEqual([failed.title, failed.since], ['The last 4 deploys failed', '2026-12-18T22:16:07Z'])
  assert.equal(failed.detail, 'LinkedIn Worker did not build. The next merge tries again.')
  assert.equal(finder({ lock: { detail: 'Migration in progress', url: null } }).state, 'blocked')
  assert.equal(finder().state, 'idle')
})

test('only the newest attempt of a check counts', () => {
  const node = (name: string, databaseId: number, conclusion: string | null, status = 'COMPLETED') => ({
    __typename: 'CheckRun',
    name,
    databaseId,
    status,
    conclusion,
    isRequired: false,
  })
  const summary = summarizeChecks([
    node('unit', 1, 'FAILURE'),
    node('unit', 2, 'SUCCESS'),
    node('e2e', 3, 'TIMED_OUT'),
    node('lint', 4, null, 'IN_PROGRESS'),
    node('docs', 5, 'SKIPPED'),
    { __typename: 'StatusContext', context: 'deploy-lock', state: 'PENDING', isRequired: true },
  ])
  assert.deepEqual([summary.passed, summary.running, summary.failed.map((check) => check.name)], [1, 2, ['e2e']])
  assert.equal(summary.firstFailedId, 3)
})

test('a failure is told with what GitHub noted, not with an exit code', () => {
  assert.equal(readableReason(['Process completed with exit code 1.', 'Build `cv-worker`\n failed']), 'Build cv-worker failed.')
  assert.equal(readableReason(['Process completed with exit code 1.']), null)
  assert.ok((readableReason(['word '.repeat(100)]) ?? '').length <= 222)
})

test('a stopped release is worth a look, and a failed one is not told twice', () => {
  const blocked = shop({ pull: { ...pull, conflict: true } })
  assert.equal(stageFindings(blocked, false)[0]?.severity, 'warning')
  const failed = shop({ deploy: run('failure') })
  assert.equal(stageFindings(failed, true).length, 0)
  assert.equal(stageFindings(shop({ pull }), false).length, 0)
})

test('a pull request is found by number or by link', () => {
  assert.deepEqual(readPullQuery(' #11853 '), { number: 11853, product: null })
  assert.deepEqual(readPullQuery('https://github.com/acme/studio/pull/1138/files?w=1'), { number: 1138, product: 'studio' })
  assert.equal(readPullQuery('https://github.com/somebody/else/pull/1'), null)
  assert.equal(readPullQuery('https://evil.test/github.com/acme/studio/pull/1'), null)
  assert.equal(readPullQuery('hello'), null)
})

const release = (id: number, finishedAt: string, result: Release['result'] = 'success'): Release => ({
  id: String(id),
  label: `v${id}`,
  sha: `sha${id}`,
  startedAt: finishedAt,
  startKnown: true,
  finishedAt,
  codeCutAt: finishedAt,
  result,
  by: null,
  url: '',
})

test('the release of a change is the first one that contains it', async () => {
  const releases = Array.from({ length: 20 }, (_, index) => release(index, new Date(NOW + index * 3_600_000).toISOString()))
  for (const first of [0, 2, 3, 11, 19]) {
    assert.equal((await firstContaining(releases, async (item) => Number(item.id) >= first))?.id, String(first))
  }
  assert.equal(await firstContaining(releases, async () => false), null)
  assert.equal(await firstContaining([], async () => true), null)
  const candidates = candidateReleases(
    [release(3, '2026-12-22T15:00:00Z'), release(2, '2026-12-22T14:30:00Z', 'failure'), release(1, '2026-12-22T13:00:00Z')],
    '2026-12-22T14:00:00Z',
  )
  assert.deepEqual(
    candidates.map((item) => item.id),
    ['3'],
  )
})

const facts = (over: Partial<PullFacts> = {}): PullFacts => ({
  product: 'shop',
  number: 11853,
  title: 'Resolve lead emails',
  url: 'https://github.com/pull',
  author: 'somebody',
  base: 'develop',
  draft: false,
  createdAt: '2026-12-21T10:00:00Z',
  mergedAt: '2026-12-22T10:44:00Z',
  closedAt: '2026-12-22T10:44:00Z',
  reason: 'Needs review',
  release: null,
  leaving: false,
  beforeHistory: false,
  ...over,
})

test('a pull request is in production, in the release going out, waiting for one, or not merged', () => {
  const live = answerPull(facts({ release: release(7, '2026-12-22T13:20:00Z') }), shop())
  assert.deepEqual([live.state, live.badge], ['live', 'In production'])
  assert.match(live.detail, /In production since Tue 22 Dec, 10:20, with release v7/)
  assert.equal(answerPull(facts({ leaving: true }), shop({ pull })).badge, 'In this release')
  const stopped = answerPull(facts({ leaving: true }), shop({ pull: { ...pull, conflict: true } }))
  assert.match(stopped.detail, /which is stopped: release #11879 conflicts with main/)
  assert.match(answerPull(facts(), shop()).detail, /Not in production yet. The next release opens Tue 22 Dec, 16:00/)
  assert.match(answerPull(facts({ base: 'feature/x' }), shop()).detail, /branch feature\/x, not into develop/)
  const open = answerPull(facts({ mergedAt: null, closedAt: null, reason: 'Approved' }), shop({ pull }))
  assert.match(open.detail, /can be merged. Merges are also paused by the release/)
  assert.equal(answerPull(facts({ mergedAt: null, closedAt: null, draft: true }), null).badge, 'Draft')
  assert.equal(answerPull(facts({ mergedAt: null }), null).state, 'closed')
})
