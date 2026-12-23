import { cached } from '../cache.ts'
import { productOf, THRESHOLDS, TTL, type ProductConfig } from '../config.ts'
import { mapLimit } from '../http.ts'
import { blockLabelOf, inOrder, latestOf, orderReason, skipReason, yieldsIn, type ReadyPull } from '../merge-queue.ts'
import type { QueueSettings } from '../settings.ts'
import type { MergeQueue, ProductId, QueuedPull, Snapshot } from '../types.ts'
import { newestChecks, readChecks, type Check } from './checks.ts'
import { graphql } from './github-client.ts'

interface QueueNode {
  number: number
  title: string
  url: string
  createdAt: string
  isDraft: boolean
  mergeable: string
  reviewDecision: string | null
  author: { login: string } | null
  labels: { nodes: { name: string }[] }
  reviews: { nodes: { submittedAt: string }[] }
  timelineItems: { nodes: { __typename: string; createdAt: string; label?: { name: string } }[] }
  commits: { nodes: { commit: { committedDate: string; statusCheckRollup: { state: string } | null } }[] }
}

interface QueueAnswer {
  repository: { ref: { target: { committedDate: string } } | null; object: { text: string } | null }
  search: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: QueueNode[] }
}

/** The queue keeps its own notes in a file of a branch that has nothing else. */
const QUEUE = `query($q:String!,$owner:String!,$name:String!,$branch:String!,$after:String){
  repository(owner:$owner,name:$name){ref(qualifiedName:$branch){target{... on Commit{committedDate}}} object(expression:"merge-queue-state:state.json"){... on Blob{text}}}
  search(query:$q,type:ISSUE,first:50,after:$after){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number title url createdAt isDraft mergeable reviewDecision author{login} labels(first:50){nodes{name}} reviews(last:1,states:[APPROVED]){nodes{submittedAt}} timelineItems(last:50,itemTypes:[LABELED_EVENT,UNLABELED_EVENT,READY_FOR_REVIEW_EVENT]){nodes{__typename ... on LabeledEvent{createdAt label{name}} ... on UnlabeledEvent{createdAt label{name}} ... on ReadyForReviewEvent{createdAt}}} commits(last:1){nodes{commit{committedDate statusCheckRollup{state}}}}}}}
}`

async function readQueue({ repo, mergeBranch }: ProductConfig, { readyLabel }: QueueSettings) {
  const [owner, name] = repo.split('/')
  const q = `repo:${repo} is:pr is:open base:${mergeBranch} label:"${readyLabel}"`
  const nodes: QueueNode[] = []
  let after: string | null = null
  let answer: QueueAnswer
  do {
    answer = await graphql<QueueAnswer>(QUEUE, { q, owner, name, branch: `refs/heads/${mergeBranch}`, after })
    nodes.push(...answer.search.nodes)
    after = answer.search.pageInfo.hasNextPage ? answer.search.pageInfo.endCursor : null
  } while (after)
  const { ref, object } = answer.repository
  return { nodes, lastMergeAt: ref?.target.committedDate ?? null, yields: yieldsIn(object?.text ?? null) }
}

interface Candidate extends ReadyPull {
  /** Not everything passed. While something is pending, such as during a release, GitHub does not say that another one failed. */
  unsettled: boolean
  /** The ones that it needs, once they were read. */
  checks: Check[] | null
  /** Since when it has the turn. */
  turnAt: string | null
  /** Since when nothing stops it, as far as its labels, its reviews and its commits tell. */
  ableAt: string
}

const COMES_BACK_MS = 60_000

/**
 * Since when it is in the queue. To send one to the end, the queue takes its label off and puts it back, so a label that comes
 * back at once never left, and the wait goes on.
 */
function queuedSince(events: QueueNode['timelineItems']['nodes'], readyLabel: string): string | null {
  let since: string | null = null
  let removedAt = 0
  for (const { __typename, createdAt, label } of events) {
    if (label?.name !== readyLabel) continue
    if (__typename === 'UnlabeledEvent') removedAt = Date.parse(createdAt)
    else if (!since || Date.parse(createdAt) - removedAt > COMES_BACK_MS) since = createdAt
  }
  return since
}

function candidateOf(node: QueueNode, rules: QueueSettings, yields: number): Candidate {
  const events = node.timelineItems.nodes
  const labels = node.labels.nodes.map((label) => label.name)
  const labeled = (wanted: string) =>
    latestOf(events.filter(({ __typename, label }) => __typename === 'LabeledEvent' && label?.name === wanted).map((event) => event.createdAt))
  const released = events.filter(
    ({ __typename, label }) =>
      __typename === 'ReadyForReviewEvent' || (__typename === 'UnlabeledEvent' && label && blockLabelOf([label.name], rules)),
  )
  const commit = node.commits.nodes[0]?.commit
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    author: node.author?.login ?? null,
    labels,
    createdAt: node.createdAt,
    draft: node.isDraft,
    conflict: node.mergeable === 'CONFLICTING',
    reviewDecision: node.reviewDecision,
    failed: [],
    yields,
    unsettled: (commit?.statusCheckRollup?.state ?? 'SUCCESS') !== 'SUCCESS',
    checks: null,
    turnAt: labels.includes(rules.processingLabel) ? labeled(rules.processingLabel) : null,
    ableAt: latestOf([
      node.createdAt,
      queuedSince(events, rules.readyLabel),
      ...released.map((event) => event.createdAt),
      node.reviews.nodes[0]?.submittedAt,
      // The newest commit of one that already had the turn is of the queue, which brought it up to date.
      yields > 0 ? null : commit?.committedDate,
    ]) as string,
  }
}

const FAILED = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'ACTION_REQUIRED'])
const AT_ONCE = 5

const requiredChecks = async (repo: string, { number }: Candidate): Promise<Check[]> =>
  newestChecks(await readChecks(repo, number)).filter(({ node }) => node.isRequired)

/** The queue tries again a check that was cancelled, so that one is not a failure. */
async function withFailures(repo: string, pull: Candidate): Promise<Candidate> {
  const checks = await requiredChecks(repo, pull)
  return { ...pull, checks, failed: checks.flatMap(({ name, outcome }) => (FAILED.has(outcome) ? [name] : [])) }
}

/** Checks that passed late, such as after a second try, also kept a pull request waiting. */
async function passedAt(repo: string, pull: Candidate): Promise<string> {
  if (pull.yields > 0) return pull.ableAt
  const checks = pull.checks ?? (await requiredChecks(repo, pull))
  return latestOf([pull.ableAt, ...checks.map(({ node }) => node.completedAt ?? node.createdAt)]) as string
}

const STALLED_MS = THRESHOLDS.queueStalledHours * 3_600_000

export async function loadMergeQueue(id: ProductId, rules: QueueSettings): Promise<MergeQueue> {
  const product = productOf(id)
  const { repo } = product
  const { nodes, lastMergeAt, yields } = await readQueue(product, rules)
  const all = nodes.map((node) => candidateOf(node, rules, yields.get(node.number) ?? 0))
  const turn = all.find((pull) => pull.labels.includes(rules.processingLabel)) ?? null
  const rest = await mapLimit(
    inOrder(
      all.filter((pull) => pull !== turn),
      rules,
    ),
    AT_ONCE,
    async (pull) => (rules.evictOnRequiredFail && pull.unsettled && !skipReason(pull, rules) ? withFailures(repo, pull) : pull),
  )
  const next = rest.filter((pull) => !skipReason(pull, rules))

  // Only a queue that merged nothing in hours needs the exact moment, which costs one more request for each pull request.
  const long = (time: string | null) => !time || Date.now() - Date.parse(time) >= STALLED_MS
  const able = await mapLimit(next, AT_ONCE, async (pull) =>
    long(lastMergeAt) && long(pull.ableAt) ? passedAt(repo, pull) : pull.ableAt,
  )
  const waiting = [...able, ...(turn ? [turn.yields > 0 ? turn.ableAt : (turn.turnAt ?? turn.ableAt)] : [])]

  const told = ({ number, title, url, author }: Candidate, reason: string): QueuedPull => ({ number, title, url, author, reason })
  return {
    product: id,
    merging: turn && { ...told(turn, orderReason(turn, rules)), since: turn.turnAt },
    next: next.map((pull) => told(pull, orderReason(pull, rules))),
    skipped: rest.flatMap((pull) => {
      const reason = skipReason(pull, rules)
      return reason ? [told(pull, reason)] : []
    }),
    waitingSince: waiting.sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null,
    lastMergeAt,
    url: `https://github.com/${repo}/pulls?q=${encodeURIComponent(`is:pr is:open label:"${rules.readyLabel}"`)}`,
  }
}

/** The queue of a product, or null when its pull requests are merged without one. */
export async function getMergeQueue(id: ProductId, options?: { force?: boolean }): Promise<Snapshot<MergeQueue> | null> {
  const rules = productOf(id).mergeQueue
  return rules && cached(`queue-${id}`, TTL.queue, () => loadMergeQueue(id, rules), options)
}

const PATIENCE_MS = 1000

/**
 * The same, for the pages that only want to know if it moves. A long queue takes many seconds to read, because GitHub answers
 * about the checks of one pull request at a time, so they do not wait for it: it goes on loading for the next time.
 */
export async function glanceAtMergeQueue(id: ProductId): Promise<Snapshot<MergeQueue> | null> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<Snapshot<MergeQueue>>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'error', error: 'It is still loading.', at: Date.now() }), PATIENCE_MS)
  })
  const queue = await Promise.race([getMergeQueue(id), late])
  clearTimeout(timer)
  return queue
}
