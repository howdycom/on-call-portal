import assert from 'node:assert/strict'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import type { WorkflowRun } from '../src/lib/sources/github-client.ts'
import { ago, mergesInto, NOW, run, suitesOf } from './support/fixtures.ts'

let read: () => Promise<WorkflowRun[]>
beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.stubEnv('GITHUB_TOKEN', 'token')
  // What the portal remembers goes away when it starts again, so each test starts without it.
  vi.resetModules()
  const { deployRuns } = await import('../src/lib/sources/deploy-runs.ts')
  read = () => deployRuns('acme/shop', 'deploy.yml', 'main')
})
afterEach(() => void vi.useRealTimers())

/** A release for each number of hours ago, with the newest first. */
const releases = (...hours: number[]) => hours.map((at) => run({ head_sha: `sha${String(at).replace('.', '_')}`, created_at: ago(at), updated_at: ago(at - 0.5) }))

interface World {
  listed: WorkflowRun[]
  merged: { head_sha: string; created_at: string }[]
  suites?: (query: string) => unknown
  merges?: () => unknown
}

/** Gives back the commits that were asked for in each question. */
function github({
  listed,
  merged,
  merges = () => mergesInto(...merged),
  suites = (query) => suitesOf(query, merged as WorkflowRun[], 'deploy.yml', 'main'),
}: World) {
  const asked: string[][] = []
  connect(NOW, (address: string, init?: RequestInit) => {
    if (address.endsWith('/deploy.yml/runs?branch=main&per_page=100')) return Response.json({ workflow_runs: listed })
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: object }
    if (query.includes('states:MERGED')) {
      assert.deepEqual(variables, { owner: 'acme', name: 'shop', branch: 'main' })
      return Response.json(merges())
    }
    asked.push([...query.matchAll(/oid:"(\w+)"/g)].map(([, sha]) => sha as string))
    const answer = suites(query)
    return answer instanceof Response ? answer : Response.json(answer)
  })
  return asked
}

test('a list with every merge is taken as it is', async () => {
  const warn = vi.spyOn(console, 'warn')
  const all = releases(2, 30, 50)
  const asked = github({ listed: all, merged: all })
  assert.deepEqual(await read(), all)
  assert.deepEqual([asked.length, warn.mock.calls.length], [0, 0])
})

test('the releases that the list leaves out are read from their commits, once', async () => {
  const warn = vi.spyOn(console, 'warn')
  const all = releases(2, 10, 30, 50)
  const [newest, second, third, oldest] = all as [WorkflowRun, WorkflowRun, WorkflowRun, WorkflowRun]
  const asked = github({ listed: [third, oldest], merged: all })
  assert.deepEqual(await read(), all)
  assert.deepEqual(asked, [[newest.head_sha, second.head_sha]])
  assert.match(String(warn.mock.calls[0]?.[0]), /^GitHub left 2 of the runs of deploy\.yml in acme\/shop out of its list$/)
  // The list still leaves them out, and nothing has to be asked again.
  assert.deepEqual(await read(), all)
  assert.equal(asked.length, 1)
})

test('what is older than the list is not missing from it, unless the list is empty', async () => {
  const all = releases(2, 30, 50)
  assert.deepEqual(github({ listed: all.slice(0, 2), merged: all }), [])
  assert.deepEqual(await read(), all.slice(0, 2))
  const asked = github({ listed: [], merged: all })
  vi.resetModules()
  const { deployRuns } = await import('../src/lib/sources/deploy-runs.ts')
  assert.deepEqual(await deployRuns('acme/shop', 'deploy.yml', 'main'), all)
  assert.deepEqual(asked, [['sha2', 'sha30', 'sha50']])
})

test('a merge that started nothing is asked only once, and a recent one until it has its run', async () => {
  const [recent, , oldest] = releases(0.2, 10, 50) as [WorkflowRun, WorkflowRun, WorkflowRun]
  const quiet = { head_sha: 'sha10', created_at: ago(10) }
  const world = { listed: [oldest], merged: [recent, quiet, oldest] }
  const asked = github({ ...world, suites: (query) => suitesOf(query, [], 'deploy.yml', 'main') })
  assert.deepEqual(await read(), [oldest])
  assert.deepEqual(await read(), [oldest])
  assert.deepEqual(asked, [['sha0_2', 'sha10'], ['sha0_2']])
})

test('only the runs of the workflow in the branch count, also the one that goes on', async () => {
  const going = run({ head_sha: 'sha2', status: 'in_progress', conclusion: null, created_at: ago(2), actor: null })
  const [oldest] = releases(50) as [WorkflowRun]
  const suites = (query: string) => {
    const nodesOf = (file: string, branch: string, id: number) =>
      suitesOf(query, [{ ...going, id }], file, branch).data.repository.c0!.checkSuites.nodes
    const [own] = nodesOf('deploy.yml', 'main', going.id)
    const nodes = [
      { ...own, workflowRun: null },
      { ...own, branch: null },
      ...nodesOf('redeploy.yml', 'main', 1),
      ...nodesOf('deploy.yml', 'develop', 2),
      own,
    ]
    return { data: { repository: { c0: { checkSuites: { nodes } } } } }
  }
  github({ listed: [oldest], merged: [going, oldest], suites })
  assert.deepEqual(await read(), [going, oldest])
})

test('many are asked in groups, and a merge without its commit is left out', async () => {
  const all = releases(...Array.from({ length: 46 }, (_, index) => index + 1))
  const asked = github({ listed: all.slice(-1), merged: all })
  assert.equal((await read()).length, 46)
  assert.deepEqual(asked.map((group) => group.length), [20, 20, 5])

  const lost = { data: { repository: { pullRequests: { nodes: [{ mergedAt: ago(1), mergeCommit: null }] } } } }
  github({ listed: all, merged: [], merges: () => lost })
  assert.equal((await read()).length, 46)
})

test('when the list cannot be completed there is no list, because one with holes looks like a good one', async () => {
  const all = releases(2, 30, 50)
  github({ listed: all.slice(1), merged: all, suites: () => new Response('', { status: 502 }) })
  await assert.rejects(read(), /GitHub answered with an error \(502\)/)
  github({ listed: all.slice(1), merged: all })
  assert.deepEqual(await read(), all)
})
