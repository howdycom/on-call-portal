import { cached } from '../cache.ts'
import { productOf, PULL_WINDOW_DAYS, TTL } from '../config.ts'
import { mapLimit } from '../http.ts'
import { needOf } from '../merge-queue.ts'
import type { QueueSettings, RepairSettings } from '../settings.ts'
import type { ProductId, RepairedPull, Repairs, Snapshot } from '../types.ts'
import { failedIn, requiredChecks } from './checks.ts'
import { inSeconds, searchPulls } from './github-client.ts'

interface RepairNode {
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  mergeable: string
  reviewDecision: string | null
  author: { login: string } | null
  labels: { nodes: { name: string }[] }
  timelineItems: { nodes: { createdAt: string; actor: { login: string } | null; label: { name: string } }[] }
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] }
}

const FIELDS =
  'number title url state isDraft mergeable reviewDecision author{login} labels(first:50){nodes{name}} timelineItems(last:100,itemTypes:[LABELED_EVENT]){nodes{... on LabeledEvent{createdAt actor{login} label{name}}}} commits(last:1){nodes{commit{statusCheckRollup{state}}}}'

const AT_ONCE = 5
const WINDOW_MS = PULL_WINDOW_DAYS * 86_400_000

/** The last time that a label was put on. */
const lastPut = ({ timelineItems }: RepairNode, name: string) => timelineItems.nodes.findLast(({ label }) => label.name === name)

/** What it needs from a person, or null when it is in the queue. */
async function waitOf(repo: string, node: RepairNode, rules: QueueSettings, { label, holdLabel }: RepairSettings): Promise<RepairedPull | null> {
  const { number, title, url, author, isDraft, mergeable, reviewDecision, commits } = node
  const labels = node.labels.nodes.map(({ name }) => name)
  const repair = lastPut(node, label)
  // Anybody can put that label. Only the one of the repairer goes away by reading the change.
  const repairer = repair?.actor?.login
  const held = repairer !== undefined && labels.includes(holdLabel) && lastPut(node, holdLabel)?.actor?.login === repairer
  const settled = (commits.nodes[0]?.commit.statusCheckRollup?.state ?? 'SUCCESS') === 'SUCCESS'
  const failed = settled ? [] : failedIn(await requiredChecks(repo, number))
  const state = { labels, draft: isDraft, conflict: mergeable === 'CONFLICTING', reviewDecision, failed }
  const reason = needOf(state, rules, held ? holdLabel : null)
  return reason ? { number, title, url, author: author?.login ?? null, reason, repairedAt: repair?.createdAt ?? null } : null
}

export async function loadRepairs(id: ProductId, rules: QueueSettings, settings: RepairSettings): Promise<Repairs> {
  const { repo, mergeBranch } = productOf(id)
  const from = Date.now() - WINDOW_MS
  const find = (which: string) => searchPulls<RepairNode>(FIELDS, `repo:${repo} is:pr ${which} base:${mergeBranch} label:"${settings.label}"`)
  // One that was repaired in the last days cannot have been closed before them.
  const [open, closed] = await Promise.all([find('is:open'), find(`is:closed closed:>=${inSeconds(from)}`)])
  const time = (at: string | null | undefined) => (at ? Date.parse(at) : 0)
  const recent = [...open, ...closed].filter((node) => time(lastPut(node, settings.label)?.createdAt) >= from)
  const waiting = await mapLimit(open, AT_ONCE, (node) => waitOf(repo, node, rules, settings))
  return {
    product: id,
    waiting: waiting.flatMap((pull) => pull ?? []).sort((a, b) => time(a.repairedAt) - time(b.repairedAt)),
    recent: {
      repaired: recent.length,
      merged: recent.filter(({ state }) => state === 'MERGED').length,
      closed: recent.filter(({ state }) => state === 'CLOSED').length,
    },
  }
}

/** The repaired pull requests of a product, or null when nothing repairs them. */
export async function getRepairs(id: ProductId, options?: { force?: boolean }): Promise<Snapshot<Repairs> | null> {
  const rules = productOf(id).mergeQueue
  const settings = rules?.repairs
  return settings ? cached(`repairs-${id}`, TTL.queue, () => loadRepairs(id, rules, settings), options) : null
}
