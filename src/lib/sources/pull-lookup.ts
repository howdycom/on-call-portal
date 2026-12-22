import { productOf } from '../config.ts'
import { HttpError } from '../http.ts'
import { answerPull, candidateReleases, type PullFacts } from '../pull-answer.ts'
import { classifyWaiting } from '../pull-math.ts'
import type { ProductId, PullAnswer, Release, ReleaseInfo, ReleaseStage } from '../types.ts'
import { get, graphql } from './github-client.ts'

interface PullNode {
  title: string
  url: string
  author: { login: string } | null
  baseRefName: string
  isDraft: boolean
  createdAt: string
  mergedAt: string | null
  closedAt: string | null
  mergeCommit: { oid: string } | null
  reviewDecision: string | null
  mergeable: string | null
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

const PULL = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issueOrPullRequest(number:$number){... on PullRequest{title url author{login} baseRefName isDraft createdAt mergedAt closedAt mergeCommit{oid} reviewDecision mergeable commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}`

const contained = new Map<string, boolean>()
const CONTAINS = new Set(['ahead', 'identical'])

async function contains(repo: string, release: string, change: string): Promise<boolean> {
  const key = `${repo} ${release} ${change}`
  const known = contained.get(key)
  if (known !== undefined) return known
  let answer = false
  try {
    answer = CONTAINS.has((await get<{ status: string }>(`/repos/${repo}/compare/${change}...${release}?per_page=1`)).status)
  } catch (error) {
    if (!(error instanceof HttpError && error.status === 404)) throw error
  }
  contained.set(key, answer)
  return answer
}

const NEXT_RELEASES = 3

/**
 * The first release with this change. It is almost always one of the next few, so those are asked together. Releases only ever
 * add changes, so the rest of the list can be halved instead of walked.
 */
export async function firstContaining(releases: Release[], has: (release: Release) => Promise<boolean>): Promise<Release | null> {
  const next = releases.slice(0, NEXT_RELEASES)
  const answers = await Promise.all(next.map(has))
  const found = next[answers.indexOf(true)]
  if (found) return found
  const last = releases.at(-1)
  if (!last || releases.length <= NEXT_RELEASES || !(await has(last))) return null
  let low = NEXT_RELEASES
  let high = releases.length - 1
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (await has(releases[middle] as Release)) high = middle
    else low = middle + 1
  }
  return releases[low] as Release
}

async function findPull(id: ProductId, number: number): Promise<PullNode | null> {
  const [owner, name] = productOf(id).repo.split('/')
  try {
    const answer = await graphql<{ repository: { issueOrPullRequest: PullNode | Record<string, never> | null } }>(PULL, {
      owner,
      name,
      number,
    })
    const node = answer.repository.issueOrPullRequest
    return node && 'title' in node ? (node as PullNode) : null
  } catch (error) {
    if (error instanceof Error && /could not resolve to an issue or pull request/i.test(error.message)) return null
    throw error
  }
}

export async function lookUpPull(
  id: ProductId,
  number: number,
  info: ReleaseInfo | null,
  stage: ReleaseStage | null,
): Promise<PullAnswer | null> {
  const node = await findPull(id, number)
  if (!node) return null
  const { repo } = productOf(id)
  const change = node.mergeCommit?.oid
  const merged = node.mergedAt
  if (merged && !info) throw new Error('The releases of this product could not be read, so where it is cannot be told.')
  const release =
    merged && change && info
      ? await firstContaining(candidateReleases(info.releases, merged), (item) => contains(repo, item.sha, change))
      : null
  const leaving = !release && merged && change && stage?.target ? await contains(repo, stage.target.sha, change) : false
  const oldest = Math.min(...(info?.releases ?? []).map((item) => Date.parse(item.startedAt)))
  const { reason } = classifyWaiting({
    reviewDecision: node.reviewDecision,
    mergeable: node.mergeable,
    checks: node.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
  })
  const facts: PullFacts = {
    product: id,
    number,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? null,
    base: node.baseRefName,
    draft: node.isDraft,
    createdAt: node.createdAt,
    mergedAt: merged,
    closedAt: node.closedAt,
    release,
    leaving,
    beforeHistory: merged !== null && Date.parse(merged) < oldest,
    reason,
  }
  return answerPull(facts, stage)
}
