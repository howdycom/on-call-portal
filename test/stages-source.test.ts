import assert from 'node:assert/strict'
import { beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import { productOf } from '../src/lib/config.ts'
import type { ReleaseSettings } from '../src/lib/settings.ts'
import { quietReason, summarizeChecks } from '../src/lib/sources/stages.ts'
import type { ProductId } from '../src/lib/types.ts'
import { ago, mergesInto, NOW, run } from './support/fixtures.ts'
import { answerRoutes, zipAnswer } from './support/web.ts'

vi.mock('../src/lib/tokens.ts', () => ({ githubToken: async () => 'token' }))
const STYLE = productOf('studio').release as ReleaseSettings<'announced'>
beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(NOW))

/** Asks a portal that just started, because one that has been running remembers the runs it already saw. */
async function readStage(id: ProductId) {
  vi.resetModules()
  const { loadStage } = await import('../src/lib/sources/stages.ts')
  return loadStage(id)
}

const check = (name: string, conclusion: string, over: object = {}) => ({
  __typename: 'CheckRun',
  databaseId: 1,
  name,
  status: 'COMPLETED',
  conclusion,
  isRequired: true,
  ...over,
})

test('only the newest attempt of each check counts, whatever kind of check it is', () => {
  const status = (context: string | undefined, state?: string) => ({
    __typename: 'StatusContext',
    context,
    state,
    isRequired: false,
  })
  const { passed, running, failed, firstFailedId } = summarizeChecks([
    check('lint', 'FAILURE', { databaseId: 1 }),
    check('lint', 'SUCCESS', { databaseId: 2 }),
    check('test', 'SUCCESS', { databaseId: 9 }),
    check('test', 'FAILURE', { databaseId: 3 }),
    check('e2e', '', { databaseId: 4, status: 'IN_PROGRESS', conclusion: null }),
    check('odd', '', { databaseId: 5, conclusion: null }),
    status('ci', 'PENDING'),
    status('ci', 'SUCCESS'),
    status(undefined),
  ])
  assert.deepEqual([passed, running, firstFailedId], [3, 1, 5])
  assert.deepEqual(
    failed.map(({ name }) => name),
    ['odd', ''],
  )
  assert.equal(summarizeChecks([status('ci', 'FAILURE')]).firstFailedId, null)
})

type Shop = { pull?: object; backport?: object; deploys?: object[]; openings?: object[]; checks?: object[] }

/** GitHub, for the addresses that a test cares about. */
const github = (answers: Record<string, (query: string) => unknown>) =>
  connect(NOW, (address: string, init?: RequestInit) => {
    const found = Object.entries(answers).find(([part]) => address.includes(part))
    return found ? Response.json(found[1](String(init?.body))) : null
  })

function shop({ pull, backport, deploys = [], openings = [], checks = [null as never] }: Shop) {
  const pages = [...checks]
  github({
    graphql: (query) => {
      if (query.includes('backports')) {
        const nodes = pull ? [pull] : []
        return { data: { repository: { pullRequests: { nodes } }, search: { nodes: backport ? [backport] : [] } } }
      }
      if (query.includes('states:MERGED')) return mergesInto()
      const statusCheckRollup = pages.shift() ?? null
      return { data: { repository: { pullRequest: { commits: { nodes: [{ commit: { statusCheckRollup } }] } } } } }
    },
    'open-release.yml': () => ({ workflow_runs: openings }),
    'deploy.yml': () => ({ workflow_runs: deploys }),
    annotations: () => [{ annotation_level: 'failure', message: 'A test broke' }],
    'runs/700/jobs': () => ({ jobs: [] }),
    '/jobs': () => ({ jobs: [{ id: 5, name: 'Build', conclusion: 'failure' }] }),
  })
  return readStage('shop')
}

const releasePull = (over: object = {}) => ({
  number: 30,
  url: 'https://github.test/pull/30',
  createdAt: ago(2),
  headRefOid: 'eeeeeee9999',
  mergeable: 'MERGEABLE',
  reviewDecision: null,
  ...over,
})
const contexts = (nodes: object[], endCursor: string | null = null) => ({
  contexts: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes },
})

test('Shop: a release with a failing check says which one and why', async () => {
  const stage = await shop({
    pull: releasePull(),
    checks: [contexts([check('lint', 'SUCCESS')], 'next'), contexts([check('e2e', 'FAILURE', { databaseId: 8 })])],
  })
  assert.deepEqual([stage.state, stage.badge, stage.detail], ['blocked', 'Checks failing', 'e2e. A test broke.'])
  assert.deepEqual(stage.target, { label: '#30', sha: 'eeeeeee9999' })
})

test('Shop: a release without checks waits for its approval, unless it has it, a conflict or a review against it', async () => {
  assert.equal((await shop({ pull: releasePull() })).badge, 'Needs approval')
  assert.equal((await shop({ pull: releasePull({ reviewDecision: 'APPROVED' }) })).badge, 'Ready to merge')
  assert.equal((await shop({ pull: releasePull({ reviewDecision: 'CHANGES_REQUESTED' }) })).badge, 'Changes requested')
  assert.equal((await shop({ pull: releasePull({ mergeable: 'CONFLICTING' }) })).badge, 'Conflict')
})

test('Shop: the last deploy, a hotfix to bring back and a release that could not open are told too', async () => {
  const going = run({ status: 'in_progress', conclusion: null, head_sha: 'fffffff9999' })
  assert.equal((await shop({ deploys: [run({ conclusion: 'cancelled' }), going] })).title, 'Release fffffff is going out')

  const broke = run({ conclusion: 'failure' })
  const failed = await shop({ deploys: [broke] })
  assert.deepEqual([failed.badge, failed.detail], ['Deploy failed', 'Build: A test broke.'])
  const unexplained = await shop({ deploys: [run({ id: 700, conclusion: 'failure' })] })
  assert.equal(unexplained.detail, 'Open the run to see which part failed.')

  const backport = {
    number: 31,
    url: 'https://github.test/pull/31',
    createdAt: ago(1),
    headRefName: 'automation/backmerge-main-to-develop-1',
  }
  assert.equal((await shop({ backport })).badge, 'Backport needed')

  const unopened = await shop({ openings: [run({ status: 'queued' }), run({ conclusion: 'failure' })] })
  assert.deepEqual([unopened.badge, unopened.detail], ['Not opened', 'A test broke.'])
  const unknown = await shop({ openings: [run({ id: 700, conclusion: 'failure' })] })
  assert.equal(unknown.detail, 'The run that opens it failed.')

  assert.equal((await shop({ openings: [run()], deploys: [run()] })).state, 'idle')
})

const ANNOUNCE = 'Announce the production release'
const announced = (...steps: string[]) => ({
  name: ANNOUNCE,
  conclusion: 'success',
  steps: steps.map((name) => ({ name, conclusion: 'success' })),
})

interface Studio {
  freeze?: unknown
  gates?: { run: ReturnType<typeof run>; artifacts?: [id: number, name: string, over?: object][]; jobs?: object[] }[]
  records?: Record<number, object>
  deploys?: object[]
  releases?: object[]
}

function studio({ freeze, gates = [], records = {}, deploys = [], releases = [] }: Studio) {
  const gate = (url: URL) => gates.find(({ run: { id } }) => url.pathname.includes(`/runs/${id}/`))
  answerRoutes({
    DEPLOY_FREEZE: freeze ?? new Response('none', { status: 404 }),
    'production-release.yml': { workflow_runs: gates.map((item) => item.run) },
    'deploy-production.yml': { workflow_runs: deploys },
    'releases?': releases,
    '/zip': (url: URL) => zipAnswer(records[Number(url.pathname.split('/').at(-2))])(),
    '/artifacts': (url: URL) => ({
      artifacts: (gate(url)?.artifacts ?? []).map(([id, name, over]) => ({
        id,
        name,
        created_at: ago(1),
        expired: false,
        ...over,
      })),
    }),
    '/jobs': (url: URL) => ({ jobs: gate(url)?.jobs ?? [] }),
    annotations: [],
  })
  return readStage('studio')
}

test('Studio: a freeze stops everything, and without permission to know it there is no answer', async () => {
  assert.equal((await studio({ freeze: { value: ' true ' } })).badge, 'Frozen')
  assert.equal((await studio({ freeze: { value: 'false' } })).state, 'idle')
  await assert.rejects(studio({ freeze: () => new Response('no', { status: 500 }) }), /GitHub answered with an error \(500\)/)
})

test('Studio: an announced release waits for its Go / No-Go, in the thread where it was announced', async () => {
  const gate = run({ created_at: ago(1), event: 'schedule' })
  const thread = await studio({
    gates: [{ run: gate, artifacts: [[601, 'production-release-state']] }],
    records: { 601: { sha: '1111111aaaa', channel: 'C1', thread_ts: '17.05' } },
  })
  assert.deepEqual([thread.badge, thread.target?.label], ['Go / No-Go open', '1111111'])
  assert.deepEqual(thread.link, { label: 'Open the thread', url: 'https://acme.slack.com/archives/C1/p1705' })
  const go = await studio({
    gates: [{ run: gate, artifacts: [[602, 'production-release-state']] }],
    records: { 602: { sha: '1111111aaaa', channel: 'C1', go_ts: '18.01' } },
  })
  assert.match(go.link?.url ?? '', /p1801$/)
  const nowhere = await studio({
    gates: [{ run: gate, artifacts: [[603, 'production-release-state']] }],
    records: { 603: { sha: '1111111aaaa' } },
  })
  assert.equal(nowhere.link?.label, 'Open the run')
})

test('Studio: a No Go holds the release until its window closes', async () => {
  const gate = run({ created_at: ago(1) })
  const stage = await studio({
    gates: [
      { run: run({ created_at: ago(0.5) }), artifacts: [[610, `production-release-held-${gate.id}-2300`]] },
      { run: gate, artifacts: [[609, 'production-release-state', { expired: true }], [611, 'production-release-state']] },
    ],
    records: { 611: { sha: '2222222aaaa' } },
  })
  assert.deepEqual([stage.badge, stage.detail.includes('20:00')], ['No Go', true])
})

test('Studio: an approved release is followed until its deploy ends', async () => {
  const gate = run({ created_at: ago(1) })
  const approved = { run: gate, artifacts: [[620, 'production-release-approved-1']] as [number, string][] }
  const records = { 620: { sha: '3333333aaaa' } }
  const releases = [{ published_at: null }, { published_at: ago(40) }]
  assert.equal((await studio({ gates: [approved], records, releases })).title, 'Release 3333333 is going out')
  const deploy = run({ display_title: `Production release ${gate.id}`, conclusion: 'failure' })
  const failed = await studio({ gates: [approved], records, releases, deploys: [run(), deploy] })
  assert.equal(failed.badge, 'Deploy failed')
})

test('Studio: an attempt that failed says why, when GitHub knows it', async () => {
  const jobs = [{ id: 6, name: 'Plan', conclusion: 'failure' }]
  const known = await studio({ gates: [{ run: run({ conclusion: 'failure' }), jobs }] })
  assert.deepEqual([known.badge, known.detail], ['Release failed', 'It stopped at "Plan".'])
  const unknown = await studio({ gates: [{ run: run({ conclusion: 'failure' }) }] })
  assert.equal(unknown.detail, 'Open the run to see which part failed.')
})

test('Studio: a window that announced nothing says the reason', async () => {
  const quiet = (...steps: string[]) =>
    studio({
      gates: [
        { run: run({ event: 'schedule' }), jobs: [{ name: 'Decide', conclusion: 'success' }] },
        { run: run({ event: 'schedule' }), jobs: [announced(...steps)] },
        { run: run({ event: 'schedule', created_at: ago(90) }), jobs: [] },
      ],
    })
  assert.match((await quiet()).detail, /^Production already ran the newest version/)
  assert.equal((await quiet('Find the production plan check of the pinned release')).badge, 'Manual step needed')
  assert.equal((await quiet('Say that this window has no release')).detail, 'The last window fell on a day without releases.')
  assert.equal(quietReason([], STYLE), 'unknown')
  assert.equal(quietReason([{ id: 1, name: ANNOUNCE, status: 'completed', conclusion: 'success' }], STYLE), 'up-to-date')
})

function finder(runs: object[], jobs: object[] = [], lock?: object) {
  github({
    graphql: () => mergesInto(),
    'deploy-on-merge.yml': () => ({ workflow_runs: runs }),
    '/status': () => ({ statuses: lock ? [{ context: 'deploy-lock', state: 'pending', target_url: null, ...lock }] : [] }),
    '/jobs': () => ({ jobs }),
    annotations: () => [],
  })
  return readStage('finder')
}

test('Finder: the deploy that is going out says in which part it is, and how the ones before it ended', async () => {
  const going = run({ status: 'in_progress', conclusion: null, head_sha: '4444444aaaa' })
  const deploying = await finder(
    [going, run({ conclusion: 'failure' }), run({ conclusion: 'cancelled' }), run()],
    [{ name: 'Deploy services', status: 'in_progress' }],
  )
  assert.deepEqual([deploying.badge, deploying.detail], [
    'Deploying',
    'It is deploying the services. The one before it failed.',
  ])
  assert.equal((await finder([going, run()])).badge, 'Building')
})

test('Finder: a deploy that failed says how many in a row did', async () => {
  const jobs = [{ id: 7, name: 'Build images', conclusion: 'failure' }]
  const first = run({ conclusion: 'failure', created_at: ago(20) })
  const two = await finder([run({ conclusion: 'failure' }), first], jobs)
  assert.deepEqual([two.title, two.since, two.steps[1]?.state], ['The last 2 deploys failed', ago(20), 'blocked'])
  const unexplained = await finder([run({ conclusion: 'failure' }), run()])
  assert.equal(unexplained.detail, 'Open the run to see which part failed. The next merge tries again.')
})

test('Finder: the lock pauses the merges, and without runs there is nothing going on', async () => {
  assert.equal((await finder([run()], [], { description: 'Fixing it.' })).detail, 'Fixing it.')
  assert.equal((await finder([run()], [], { description: null })).detail, 'Merges are paused.')
  assert.equal((await finder([])).state, 'idle')
})
