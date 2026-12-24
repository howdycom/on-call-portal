import { cached } from '../cache.ts'
import { productOf, PULL_WINDOW_DAYS, TTL } from '../config.ts'
import { mapLimit } from '../http.ts'
import { needOf } from '../merge-queue.ts'
import type { QueueSettings, RepairSettings } from '../settings.ts'
import type { MergedRepair, ProductId, RepairedPull, Repairs, Snapshot } from '../types.ts'
import { failedIn, requiredChecks, runningIn } from './checks.ts'
import { inSeconds, searchPulls } from './github-client.ts'

interface RepairNode {
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  mergedAt: string | null
  isDraft: boolean
  mergeable: string
  reviewDecision: string | null
  author: { login: string } | null
  labels: { nodes: { name: string }[] }
  timelineItems: { nodes: { createdAt: string; actor: { login: string } | null; label: { name: string } }[] }
  reviews: { nodes: { submittedAt: string; author: { login: string; __typename: string } | null }[] }
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

const FIELDS =
  'number title url state mergedAt isDraft mergeable reviewDecision author{login} labels(first:50){nodes{name}} timelineItems(last:100,itemTypes:[LABELED_EVENT]){nodes{... on LabeledEvent{createdAt actor{login} label{name}}}} reviews(last:50,states:[APPROVED]){nodes{submittedAt author{login __typename}}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}'

interface TriedNode {
  comments: { nodes: { createdAt: string; body: string; author: { login: string } | null }[] }
}

const AT_ONCE = 5
const WINDOW_MS = PULL_WINDOW_DAYS * 86_400_000

const time = (at: string | null) => (at ? Date.parse(at) : 0)

/** Every time that a label was put on. What happens after the merge says nothing about it. */
const putsOf = ({ timelineItems, mergedAt }: RepairNode, name: string) =>
  timelineItems.nodes.filter(({ label, createdAt }) => label.name === name && (!mergedAt || time(createdAt) <= time(mergedAt)))

/** When the bot repaired it. Anybody can put that label, and only the one of the bot is a repair. */
const repairOf = (node: RepairNode, { label, account }: RepairSettings): string | null =>
  putsOf(node, label).findLast(({ actor }) => actor?.login === account)?.createdAt ?? null

/** What it needs from a person, or null when it is in the queue. */
async function waitOf(repo: string, node: RepairNode, rules: QueueSettings, settings: RepairSettings): Promise<RepairedPull | null> {
  const { number, title, url, author, isDraft, mergeable, reviewDecision, commits } = node
  const labels = node.labels.nodes.map(({ name }) => name)
  const { account, holdLabel } = settings
  // Anybody can put that label. Only the one of the bot goes away by reading the change.
  const held = labels.includes(holdLabel) && putsOf(node, holdLabel).at(-1)?.actor?.login === account
  const settled = (commits.nodes[0]?.commit.statusCheckRollup?.state ?? 'SUCCESS') === 'SUCCESS'
  const checks = settled ? [] : await requiredChecks(repo, number)
  const state = {
    labels,
    draft: isDraft,
    conflict: mergeable === 'CONFLICTING',
    reviewDecision,
    failed: failedIn(checks),
    running: runningIn(checks),
  }
  const reason = needOf(state, rules, held ? holdLabel : null)
  return reason ? { number, title, url, author: author?.login ?? null, reason, repairedAt: repairOf(node, settings) } : null
}

/** How many it tried in the last days and left as they were. The only sign of those is what it wrote in them. */
async function failedSince(from: number, where: string, { account, label, attemptText }: RepairSettings): Promise<number> {
  const tried = await searchPulls<TriedNode>(
    'comments(last:100){nodes{createdAt body author{login}}}',
    `${where} updated:>=${inSeconds(from)} -label:"${label}" in:comments "${attemptText}"`,
  )
  const words = attemptText.toLowerCase()
  return tried.filter(({ comments }) =>
    // Somebody can also quote it.
    comments.nodes.some(({ createdAt, body, author }) => author?.login === account && time(createdAt) >= from && body.toLowerCase().includes(words)),
  ).length
}

export async function loadRepairs(id: ProductId, rules: QueueSettings, settings: RepairSettings): Promise<Repairs> {
  const { repo, mergeBranch } = productOf(id)
  const from = Date.now() - WINDOW_MS
  const where = `repo:${repo} is:pr base:${mergeBranch}`
  const labeled = `label:"${settings.label}"`
  // One that was repaired in the last days cannot have been closed before them.
  const [open, closed, failed] = await Promise.all([
    searchPulls<RepairNode>(FIELDS, `${where} is:open ${labeled}`),
    searchPulls<RepairNode>(FIELDS, `${where} is:closed closed:>=${inSeconds(from)} ${labeled}`),
    failedSince(from, where, settings),
  ])
  const recent = [...open, ...closed].flatMap((node) => {
    const repairedAt = repairOf(node, settings)
    return repairedAt && time(repairedAt) >= from ? { node, repairedAt } : []
  })
  const waiting = await mapLimit(open, AT_ONCE, (node) => waitOf(repo, node, rules, settings))
  const merged = recent.flatMap(({ node, repairedAt }): MergedRepair[] => {
    const { number, title, url, author, mergedAt, reviews } = node
    if (!mergedAt) return []
    const held = putsOf(node, settings.holdLabel).some(({ actor }) => actor?.login === settings.account)
    const approved = reviews.nodes.some(
      ({ submittedAt, author: by }) =>
        by?.__typename === 'User' && by.login !== settings.account && time(submittedAt) > time(repairedAt) && time(submittedAt) <= time(mergedAt),
    )
    return [{ number, title, url, author: author?.login ?? null, repairedAt, mergedAt, held, approved }]
  })
  return {
    product: id,
    waiting: waiting.flatMap((pull) => pull ?? []).sort((a, b) => time(a.repairedAt) - time(b.repairedAt)),
    repaired: recent.length,
    failed,
    merged: merged.sort((a, b) => time(b.mergedAt) - time(a.mergedAt)),
    closed: recent.filter(({ node }) => node.state === 'CLOSED').length,
  }
}

/** The repaired pull requests of a product, or null when nothing repairs them. */
export async function getRepairs(id: ProductId, options?: { force?: boolean }): Promise<Snapshot<Repairs> | null> {
  const rules = productOf(id).mergeQueue
  const settings = rules?.repairs
  return settings ? cached(`repairs-${id}`, TTL.queue, () => loadRepairs(id, rules, settings), options) : null
}
