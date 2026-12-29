import assert from 'node:assert/strict'
import { beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import { writeDisk } from '../src/lib/cache.ts'
import { loadMergedPulls, loadOpenPulls, loadReleases } from '../src/lib/sources/github.ts'
import { ago, mergesInto, NOW, run } from './support/fixtures.ts'
import { answerRoutes, zipAnswer } from './support/web.ts'

vi.mock('../src/lib/tokens.ts', () => ({ githubToken: async () => 'token' }))
beforeEach(() => void vi.spyOn(Date, 'now').mockReturnValue(NOW))

const commit = (sha: string, hours: number, over: object = {}) => ({
  sha,
  html_url: `https://github.test/${sha}`,
  parents: [1],
  author: { login: 'beto' },
  commit: { message: `Change ${sha}\n\nMore about it`, author: { name: 'Beto Ruiz' }, committer: { date: ago(hours) } },
  ...over,
})
const comparison = (commits: object[], ahead_by = commits.length) => ({ html_url: 'https://github.test/compare', ahead_by, commits })

/** GitHub, for the addresses that a test cares about. */
const github = (answers: Record<string, () => unknown>) =>
  connect(NOW, (address: string) => {
    const found = Object.entries(answers).find(([part]) => decodeURIComponent(address).includes(part))
    return found ? Response.json(found[1]()) : null
  })
const releasePull = (number: number, closed_at: string | null = null) => ({
  number,
  html_url: `https://github.test/pull/${number}`,
  state: closed_at ? 'closed' : 'open',
  closed_at,
})

test('Shop: each deploy of main is a release, and an open release pauses the merges', async () => {
  const live = run({ head_sha: 'aaaaaaa9999', created_at: ago(5) })
  const failed = run({ head_sha: 'bbbbbbb9999', conclusion: 'failure', created_at: ago(1) })
  let pulls = [releasePull(12), releasePull(11, ago(30))]
  const changes = [commit('one', 4), commit('two', 3, { author: null }), commit('merge', 2, { parents: [1, 2] })]
  github({
    graphql: () => mergesInto(failed, live),
    'deploy.yml': () => ({ workflow_runs: [failed, live] }),
    'pulls?state=all&base=main&head=acme:develop': () => pulls,
    'compare/aaaaaaa9999...develop': () => comparison(changes),
  })
  const info = await loadReleases('shop')
  assert.deepEqual(
    info.releases.map(({ label, result }) => [label, result]),
    [
      ['bbbbbbb', 'failure'],
      ['aaaaaaa', 'success'],
    ],
  )
  assert.deepEqual([info.waiting.total, info.waiting.oldestAt], [2, ago(4)])
  assert.deepEqual(
    info.waiting.changes.map(({ title, author }) => [title, author]),
    [
      ['Change two', 'Beto Ruiz'],
      ['Change one', 'beto'],
    ],
  )
  assert.deepEqual(info.lock, {
    locked: true,
    detail: 'Merges are paused while release #12 is open',
    url: 'https://github.test/pull/12',
  })
  // One that is closed, also without a merge, says since when the merges are open.
  const open = { locked: false, detail: 'Merges are open', url: null }
  pulls = [releasePull(12, ago(2)), releasePull(11, ago(30))]
  assert.deepEqual((await loadReleases('shop')).lock, { ...open, openSince: ago(2) })
  pulls = []
  assert.deepEqual((await loadReleases('shop')).lock, { ...open, openSince: null })
})

test('Studio: each published version is a release, matched with the deploy that took it out', async () => {
  const version = (tag: string, over: object = {}) => ({
    id: 1,
    tag_name: tag,
    target_commitish: `sha-${tag}`,
    created_at: ago(6),
    published_at: ago(4),
    html_url: `https://github.test/${tag}`,
    ...over,
  })
  const lock = (id: number, over: object = {}) => ({ id, created_at: ago(1), expired: false, ...over })
  let artifacts = [lock(501), lock(502, { expired: true }), lock(503, { created_at: ago(9) })]
  answerRoutes({
    'releases?': [version('v3', { published_at: null }), version('v2'), version('v1', { published_at: ago(30) })],
    'deploy-production.yml': { workflow_runs: [run({ head_sha: 'sha-v2', created_at: ago(5), updated_at: ago(4) })] },
    'production-release.yml': { workflow_runs: [run({ conclusion: 'failure', head_sha: 'ccccccc9999' }), run()] },
    'artifacts/501/zip': zipAnswer({
      locked: true,
      release: 'v3',
      since: ago(1),
      until: null,
      run_url: 'https://github.test/lock',
    }),
    'name=deploy-lock': () => ({ artifacts }),
    'compare/v2...main': comparison([], 0),
  })
  const info = await loadReleases('studio')
  assert.deepEqual(
    info.releases.map(({ label, startKnown, startedAt, by }) => [label, startKnown, startedAt, by]),
    [
      ['v2', true, ago(5), 'ana'],
      ['v1', false, ago(30), null],
    ],
  )
  assert.deepEqual(
    info.failedAttempts.map(({ label }) => label),
    ['ccccccc'],
  )
  assert.deepEqual([info.waiting.total, info.waiting.oldestAt], [0, null])
  assert.deepEqual(info.lock, {
    locked: true,
    detail: 'The merge queue is paused by a release',
    url: 'https://github.test/lock',
  })
  artifacts = []
  assert.deepEqual((await loadReleases('studio')).lock, { locked: false, detail: 'Merges are open', url: null, openSince: null })
})

test('Studio: without a published version, there is nothing to compare with', async () => {
  answerRoutes({ 'releases?': [], '.yml': { workflow_runs: [] }, artifacts: { artifacts: [] } })
  const { waiting } = await loadReleases('studio')
  assert.deepEqual(waiting, { total: 0, oldestAt: null, changes: [], url: 'https://github.com/acme/studio' })
})

test('Finder: the deploy lock pauses the merges, and a long list of changes is only counted', async () => {
  const locks = [
    { context: 'deploy-lock', state: 'pending', description: 'Fixing the deploy', target_url: 'https://github.test/lock' },
    { context: 'deploy-lock', state: 'pending', description: null, target_url: null },
    { context: 'deploy-lock', state: 'success', description: 'Open', target_url: null, created_at: ago(3) },
  ]
  let lock = locks[0]
  const changes = Array.from({ length: 40 }, (_, index) => commit(`c${index}`, 50 - index))
  github({
    graphql: () => mergesInto(),
    'deploy-on-merge.yml': () => ({ workflow_runs: [run({ head_sha: 'ddddddd9999' })] }),
    'commits/staging/status': () => ({ statuses: [{ context: 'ci', state: 'pending' }, lock] }),
    'compare/ddddddd9999...staging': () => comparison(changes, 300),
  })
  const info = await loadReleases('finder')
  assert.deepEqual([info.waiting.total, info.waiting.changes.length, info.waiting.oldestAt], [300, 30, ago(50)])
  assert.deepEqual(info.lock, { locked: true, detail: 'Fixing the deploy', url: 'https://github.test/lock' })
  lock = locks[1]
  assert.equal((await loadReleases('finder')).lock.detail, 'Merges are paused by the deploy lock')
  lock = locks[2]
  assert.deepEqual((await loadReleases('finder')).lock, { locked: false, detail: 'Merges are open', url: null, openSince: ago(3) })
})

const node = (number: number, over: object = {}) => ({
  number,
  title: `Change ${number}`,
  url: `https://github.test/pull/${number}`,
  createdAt: ago(30),
  mergedAt: ago(1),
  author: { login: 'beto', __typename: 'User' },
  timelineItems: { nodes: [] },
  ...over,
})
const found = (nodes: object[], endCursor: string | null = null) => ({
  data: { search: { pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes } },
})

const approval = (hours: number, type: string | null = 'User') => ({
  createdAt: ago(hours),
  author: type ? { __typename: type } : null,
})

test('merged pull requests are read by weeks, and a day that ended is read only once', async () => {
  const asked: string[] = []
  await writeDisk('merged-approvals-studio-2026-12-15', { at: NOW, data: [{ number: 1, mergedAt: ago(160) }] })
  connect(NOW, (_address: string, init?: RequestInit) => {
    const { variables } = JSON.parse(String(init?.body)) as { variables: { q: string; after: string | null } }
    const answer = () => {
      const [, from, to] = variables.q.match(/merged:(\S+)\.\.(\S+)/) as unknown as [string, string, string]
      asked.push(`${from}..${to}`)
      if (Date.parse(to) < NOW) return found([])
      if (!variables.after) {
        const reviews = { nodes: [approval(5), approval(3), approval(1, 'Bot'), approval(1, null)] }
        return found(
          [node(4, { mergedAt: ago(30) }), node(2, { reviews, timelineItems: { nodes: [{ createdAt: ago(20) }] } })],
          'next',
        )
      }
      return found([
        node(3, { author: null }),
        node(5, { author: { login: 'dependabot', __typename: 'User' } }),
        node(6, { author: { login: 'app', __typename: 'Bot' } }),
      ])
    }
    return Response.json(answer())
  })
  const pulls = await loadMergedPulls('studio')
  assert.deepEqual(
    pulls.map(({ number, bot, readyAt, firstApprovedAt, approvedAt, mergedAt }) => [
      number,
      bot,
      readyAt,
      firstApprovedAt,
      approvedAt,
      mergedAt,
    ]),
    [
      [1, undefined, undefined, undefined, undefined, ago(160)],
      [4, false, ago(30), null, null, ago(30)],
      [2, false, ago(20), ago(5), ago(3), ago(1)],
      [3, true, ago(30), null, null, ago(1)],
      [5, true, ago(30), null, null, ago(1)],
      [6, true, ago(30), null, null, ago(1)],
    ],
  )
  // Eight weeks in Buenos Aires, cut where the day that was known is.
  assert.equal(asked[0], '2026-10-28T03:00:00Z..2026-11-04T02:59:59Z')
  assert.ok(asked.includes('2026-12-09T03:00:00Z..2026-12-15T02:59:59Z'))
  assert.deepEqual(asked.slice(-2), Array(2).fill('2026-12-16T03:00:00Z..2026-12-23T02:59:59Z'))
  assert.equal(asked.length, 9)
  asked.length = 0
  await loadMergedPulls('studio')
  assert.deepEqual(asked, Array(2).fill('2026-12-21T03:00:00Z..2026-12-23T02:59:59Z'))
})

test('open pull requests say what they wait for', async () => {
  let first = true
  answerRoutes({
    graphql: () => {
      if (!first) return found([])
      first = false
      const commits = { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] }
      return found([
        node(7, { reviewDecision: 'APPROVED', mergeable: 'MERGEABLE', commits }),
        node(8, { author: null }),
        node(9, { commits: { nodes: [{ commit: { statusCheckRollup: null } }] }, reviewDecision: 'APPROVED' }),
      ])
    },
  })
  assert.deepEqual(
    (await loadOpenPulls('studio')).map(({ number, author, waiting, reason }) => [number, author, waiting, reason]),
    [
      [7, 'beto', 'author', 'Checks failing'],
      [8, null, 'review', 'Needs review'],
      [9, 'beto', 'merge', 'Approved'],
    ],
  )
})

test('only what people approved and goes to the branch of the product can be merged', async () => {
  const reviews = { nodes: [approval(9), approval(4), approval(2, 'Bot')] }
  const nodes = [
    { reviewDecision: 'APPROVED', baseRefName: 'main', labels: { nodes: [{ name: 'bug' }] } },
    { reviewDecision: 'APPROVED', baseRefName: 'another-change' },
    { reviewDecision: 'REVIEW_REQUIRED', baseRefName: 'main' },
    { reviewDecision: 'APPROVED', baseRefName: 'main', reviews: { nodes: [approval(2, 'Bot')] } },
  ].map((over, index) => node(10 + index, { reviews, ...over }))
  connect(NOW, (_address: string, init?: RequestInit) => Response.json(found(String(init?.body).includes(':>=') ? nodes : [])))
  assert.deepEqual(
    (await loadOpenPulls('studio')).map(({ approved }) => approved),
    [{ at: ago(4), todo: 'merge', why: 'Can be merged' }, null, null, null],
  )
})

test('without a release that worked, there is nothing to compare with', async () => {
  // The portal remembers the last list of each workflow, so this one starts without a memory.
  vi.resetModules()
  const { loadReleases } = await import('../src/lib/sources/github.ts')
  github({
    graphql: () => mergesInto(),
    'deploy.yml': () => ({ workflow_runs: [run({ conclusion: 'failure' })] }),
    'deploy-on-merge.yml': () => ({ workflow_runs: [] }),
    'pulls?state=all': () => [],
    '/status': () => ({ statuses: [] }),
  })
  for (const id of ['shop', 'finder'] as const) {
    const { waiting, lock } = await loadReleases(id)
    assert.deepEqual([waiting.total, lock.openSince], [0, null])
  }
})
