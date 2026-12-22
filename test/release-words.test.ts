import assert from 'node:assert/strict'
import { test } from 'vitest'
import { productOf } from '../src/lib/config.ts'
import { answerPull, candidateReleases, type PullFacts } from '../src/lib/pull-answer.ts'
import { classifyWaiting } from '../src/lib/pull-math.ts'
import { emailOf } from '../src/lib/sign-in.ts'
import { activeLock } from '../src/lib/sources/github.ts'
import {
  announcedStage,
  pullRequestStage,
  directStage,
  type AnnouncedFacts,
  type PullRequestFacts,
  type DirectFacts,
  type RunFacts,
} from '../src/lib/stage.ts'
import type { ReleaseStage } from '../src/lib/types.ts'
import { ago, NOW, release, stage } from './support/fixtures.ts'

const pull = (over: Partial<PullFacts> = {}): PullFacts => ({
  product: 'studio',
  number: 9,
  title: 'Add a filter',
  url: 'https://github.test/pull/9',
  author: 'beto',
  base: 'main',
  draft: false,
  createdAt: ago(40),
  mergedAt: ago(6),
  closedAt: null,
  reason: 'Needs review',
  release: null,
  leaving: false,
  beforeHistory: false,
  ...over,
})

test('a merged change older than the history is simply in production', () => {
  const old = answerPull(pull({ beforeHistory: true, release: release() }), null)
  assert.deepEqual([old.state, old.detail.endsWith('It has been in production for a while.')], ['live', true])
  const started = answerPull(pull({ release: release({ finishedAt: null }) }), null)
  assert.match(started.detail, /In production since Tue 22 Dec, 06:00, with release v1\./)
})

test('a merged change waits for the next release, whatever is known about it', () => {
  const next = (over: Partial<ReleaseStage> | null) => answerPull(pull(), over && stage(over)).detail.split('yet. ')[1]
  assert.equal(next(null), 'It goes out with the next release.')
  assert.equal(next({}), 'It goes out with the next release.')
  assert.equal(next({ state: 'blocked', title: 'Deploys are frozen' }), 'Deploys are frozen.')
  assert.equal(next({ opensAt: '2026-12-22T19:00:00Z' }), 'The next release opens Tue 22 Dec, 16:00.')
})

test('releases that could contain a change go from the oldest to the newest, also without an end', () => {
  const list = [
    release({ label: 'v4', finishedAt: null, startedAt: ago(1) }),
    release({ label: 'v3', result: 'failure', finishedAt: ago(2) }),
    release({ label: 'v2', finishedAt: null, startedAt: ago(3) }),
    release({ label: 'v1', finishedAt: ago(9) }),
  ]
  assert.deepEqual(
    candidateReleases(list, ago(5)).map(({ label }) => label),
    ['v2', 'v4'],
  )
})

test('an approved change whose checks have not started is held, not ready', () => {
  const waiting = (checks: string | null) => classifyWaiting({ reviewDecision: 'APPROVED', mergeable: null, checks }).reason
  assert.deepEqual([waiting('EXPECTED'), waiting('PENDING'), waiting('SUCCESS')], [
    'Approved, checks running or held',
    'Approved, checks running or held',
    'Approved',
  ])
})

test('a proof whose parts are not what they should be lets nobody in', () => {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const key = { kid: 'k', kty: 'EC', crv: 'P-256', x: 'broken', y: 'broken' }
  const entered = (header: string) => emailOf(`${header}.${part({})}.c2ln`, [key], 'portal', NOW)
  assert.deepEqual([part(null), part('text'), 'not json', part({ alg: 'ES256', kid: 'k' })].map(entered), [null, null, null, null])
})

test('an older record of a release does not bring its lock back', () => {
  const record = { release: 'v1', until: null, run_url: 'https://run.test' }
  const records = [
    { ...record, locked: false, since: ago(1) },
    { ...record, locked: true, since: ago(2) },
  ]
  assert.equal(activeLock(records, NOW), null)
  assert.equal(activeLock(records.toReversed(), NOW), null)
})

const runFacts = (over: Partial<RunFacts> = {}): RunFacts => ({
  result: 'success',
  startedAt: ago(1),
  sha: 'abcdef1234',
  url: 'https://run.test',
  failure: null,
  ...over,
})

test('Shop: failing checks are listed, and running ones say if the approval is already there', () => {
  const shop = (checks: object, approved = false) => {
    const facts: PullRequestFacts = {
      deploy: null,
      backport: null,
      openingFailure: null,
      pull: {
        number: 30,
        url: 'https://pull.test',
        openedAt: ago(1),
        sha: 'abcdef1234',
        conflict: false,
        approved,
        changesRequested: false,
        checks: { passed: 2, running: 0, failed: [], firstFailure: null, ...checks },
      },
    }
    return pullRequestStage(productOf('shop'), facts, NOW).detail
  }
  const failed = ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, required: name === 'a' }))
  assert.equal(shop({ failed }), 'a, b, c and 2 more.')
  assert.equal(
    shop({ failed: failed.slice(1, 2), firstFailure: 'It broke.' }),
    'b. It broke. GitHub still lets it merge, so somebody has to decide.',
  )
  assert.equal(shop({ running: 1 }, true), '2 of 3 passed. It is already approved.')
  assert.equal(shop({ running: 1 }), '2 of 3 passed. It also needs an approval.')
})

const studio = (over: Partial<AnnouncedFacts>) =>
  announcedStage(
    productOf('studio'),
    null,
    {
      frozen: false,
      announcement: null,
      quiet: null,
      approval: null,
      deploy: null,
      held: null,
      gateFailure: null,
      lastReleaseAt: null,
      ...over,
    },
    NOW,
  )
const announcement = { at: ago(4), sha: 'abcdef1234', url: 'https://run.test', threadUrl: null, decidesAt: ago(2) }

test('Studio: a deploy that ended well leaves nothing in progress', () => {
  const approval = { at: ago(2), sha: 'abcdef1234', url: 'https://run.test' }
  assert.equal(studio({ approval, deploy: runFacts() }).state, 'idle')
})

test('Studio: a failed attempt says in which step it was', () => {
  const gateFailure = { at: ago(1), url: 'https://run.test', reason: null }
  const blocked = (over: Partial<AnnouncedFacts>) => studio({ gateFailure, ...over }).steps.findIndex(({ state }) => state === 'blocked')
  assert.deepEqual([blocked({}), blocked({ announcement })], [0, 1])
})

test('Studio: a window that closed without a release says what stopped it and when the next one opens', () => {
  assert.equal(
    studio({ announcement }).detail,
    'The Go / No-Go did not approve it. The next one opens Tue 22 Dec, 16:00.',
  )
  assert.match(studio({ announcement, held: { until: ago(1) } }).detail, /^A No Go held it\./)
})

test('Finder: a lock links to its run, and a failure says since when', () => {
  const facts: DirectFacts = {
    run: runFacts({ result: 'failure' }),
    runningStep: null,
    failedAtBuilds: false,
    failuresInARow: 1,
    firstFailureAt: null,
    lock: null,
  }
  assert.equal(directStage(productOf('finder'), facts, NOW).since, ago(1))
  const locked = (url: string | null) => directStage(productOf('finder'), { ...facts, lock: { detail: 'Fixing it', url } }, NOW).link
  assert.deepEqual([locked('https://run.test')?.url, locked(null)], ['https://run.test', null])
})
