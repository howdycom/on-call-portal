import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { firstContaining, lookUpPull } from '../src/lib/sources/pull-lookup.ts'
import { ago, release, releaseInfo, stage } from './support/fixtures.ts'
import { answerRoutes } from './support/web.ts'

vi.mock('../src/lib/tokens.ts', () => ({ githubToken: async () => 'token' }))

const pull = (over: object = {}) => ({
  title: 'Add a filter',
  url: 'https://github.test/pull/9',
  author: { login: 'beto' },
  baseRefName: 'main',
  isDraft: false,
  createdAt: ago(40),
  mergedAt: ago(6),
  closedAt: null,
  mergeCommit: { oid: 'change' },
  reviewDecision: null,
  mergeable: null,
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  ...over,
})

/** The pull request that GitHub has, and which releases contain its change. */
function answer(node: unknown, statusOf: Record<string, string | Response> = {}) {
  return answerRoutes({
    graphql: () => (node instanceof Error ? { errors: [{ message: node.message }] } : { data: { repository: { issueOrPullRequest: node } } }),
    '/compare/': (url: URL) => {
      const status = statusOf[url.pathname.split('...').at(-1) ?? ''] ?? 'behind'
      return typeof status === 'string' ? { status } : status
    },
  })
}

test('a number that is not a pull request has no answer', async () => {
  for (const node of [null, {}, new Error('Could not resolve to an issue or pull request with the number of 9.')]) {
    answer(node)
    assert.equal(await lookUpPull('studio', 9, releaseInfo(), null), null)
  }
  answer(new Error('Something else'))
  await assert.rejects(lookUpPull('studio', 9, releaseInfo(), null), /GitHub: Something else/)
})

test('a merged change is in the first release that contains it, and GitHub is asked once about each', async () => {
  const info = releaseInfo({
    releases: [
      release({ label: 'v3', sha: 'sha3', finishedAt: ago(1), startedAt: ago(2) }),
      release({ label: 'v2', sha: 'sha2', finishedAt: ago(4), startedAt: ago(5) }),
      release({ label: 'v1', sha: 'sha1', finishedAt: ago(9), startedAt: ago(9) }),
    ],
  })
  const web = answer(pull(), { sha2: 'ahead', sha3: 'identical' })
  const found = await lookUpPull('studio', 9, info, null)
  assert.deepEqual([found?.state, found?.detail.includes('with release v2')], ['live', true])
  const asked = web.mock.calls.length
  await lookUpPull('studio', 9, info, null)
  assert.equal(web.mock.calls.length, asked + 1)
})

test('a merged change that no release has yet may be in the one going out', async () => {
  const going = stage({ state: 'running', target: { label: 'v4', sha: 'sha4' } })
  answer(pull({ mergeCommit: { oid: 'later' }, author: null }), { sha4: 'ahead' })
  const leaving = await lookUpPull('studio', 9, releaseInfo({ releases: [] }), going)
  assert.deepEqual([leaving?.state, leaving?.author], ['leaving', null])
  answer(pull({ mergeCommit: { oid: 'gone' } }), { sha4: new Response('no', { status: 404 }) })
  assert.equal((await lookUpPull('studio', 9, releaseInfo({ releases: [] }), going))?.state, 'merged')
  answer(pull({ mergeCommit: { oid: 'unknown' } }), { sha4: new Response('no', { status: 500 }) })
  await assert.rejects(lookUpPull('studio', 9, releaseInfo({ releases: [] }), going), /GitHub answered with an error/)
})

test('without the releases, only what is not merged can be told', async () => {
  answer(pull())
  await assert.rejects(lookUpPull('studio', 9, null, null), /releases of this product could not be read/)
  answer(pull({ mergedAt: null, mergeCommit: null, commits: { nodes: [] } }))
  const open = await lookUpPull('studio', 9, null, null)
  assert.deepEqual([open?.state, open?.badge], ['open', 'Needs review'])
})

test('the first release with a change is found without asking about all of them', async () => {
  const releases = Array.from({ length: 20 }, (_, index) => release({ label: `v${index}` }))
  const search = async (first: number, among = releases) => {
    const has = vi.fn(async (item: { label: string }) => Number(item.label.slice(1)) >= first)
    return [(await firstContaining(among, has))?.label ?? null, has.mock.calls.length] as const
  }
  assert.deepEqual(await search(1), ['v1', 3])
  const [label, asked] = await search(11)
  assert.ok(label === 'v11' && asked <= 9)
  assert.deepEqual(await search(99), [null, 4])
  assert.deepEqual(await search(99, releases.slice(0, 2)), [null, 2])
  assert.deepEqual(await search(0, []), [null, 0])
})
