import type { ReadyPull } from '../../src/lib/merge-queue.ts'
import type { MergeQueue, QueuedPull } from '../../src/lib/types.ts'
import { ago } from './fixtures.ts'

export const readyPull = (number: number, over: Partial<ReadyPull> = {}): ReadyPull => ({
  number,
  title: `Change ${number}`,
  url: `https://github.test/pull/${number}`,
  author: 'ana',
  labels: ['ready to merge'],
  createdAt: ago(10),
  draft: false,
  conflict: false,
  reviewDecision: 'APPROVED',
  failed: [],
  yields: 0,
  ...over,
})

export const queuedPull = (number: number, over: Partial<QueuedPull> = {}): QueuedPull => ({
  number,
  title: `Change ${number}`,
  url: `https://github.test/pull/${number}`,
  author: 'ana',
  reason: 'No ticket',
  ...over,
})

export const mergeQueue = (over: Partial<MergeQueue> = {}): MergeQueue => ({
  product: 'shop',
  merging: null,
  next: [],
  skipped: [],
  waitingSince: null,
  lastMergeAt: null,
  url: 'https://github.test/queue',
  ...over,
})

/** A label that was put on, or taken off. */
export const labeled = (name: string, hours: number, __typename = 'LabeledEvent') => ({ __typename, createdAt: ago(hours), label: { name } })

interface Told {
  labels?: string[]
  events?: object[]
  approvedAt?: string | null
  commit?: { at: string; state: string | null } | null
  [field: string]: unknown
}

/** A pull request as GitHub describes it to the queue: marked as ready 5 hours ago, with everything in order. */
export const queueNode = (
  number: number,
  { labels = [], events = [], approvedAt = ago(6), commit = { at: ago(7), state: 'SUCCESS' }, ...over }: Told = {},
) => ({
  number,
  title: `Change ${number}`,
  url: `https://github.test/pull/${number}`,
  createdAt: ago(10),
  isDraft: false,
  mergeable: 'MERGEABLE',
  reviewDecision: 'APPROVED',
  author: { login: 'ana' },
  labels: { nodes: ['ready to merge', ...labels].map((name) => ({ name })) },
  reviews: { nodes: approvedAt ? [{ submittedAt: approvedAt }] : [] },
  timelineItems: { nodes: [labeled('ready to merge', 5), ...events] },
  commits: {
    nodes: commit
      ? [{ commit: { committedDate: commit.at, statusCheckRollup: commit.state ? { state: commit.state } : null } }]
      : [],
  },
  ...over,
})

export const checkRun = (name: string, conclusion: string | null, over: object = {}) => ({
  __typename: 'CheckRun',
  databaseId: 1,
  name,
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
  conclusion,
  completedAt: conclusion ? ago(8) : null,
  isRequired: true,
  ...over,
})

interface Fixed {
  labels?: string[]
  /** Who put each label and when, as [label, hours ago, login]. */
  put?: [string, number, string | null][]
  /** Who approved it and when, as [login, hours ago, kind of account]. */
  approvals?: [string | null, number, string?][]
  checks?: string | null
  [field: string]: unknown
}

/** The account of the bot that repairs, as GitHub calls the one of its workflows. */
export const BOT = 'github-actions'

/** A pull request that the bot repaired 5 hours ago, and that it holds until somebody reads it. */
export const repairNode = (
  number: number,
  { labels = ['do not merge'], put = [['do not merge', 5, BOT], ['queue repaired', 5, BOT]], approvals = [], checks = 'SUCCESS', ...over }: Fixed = {},
) => ({
  number,
  title: `Change ${number}`,
  url: `https://github.test/pull/${number}`,
  state: 'OPEN',
  mergedAt: null,
  isDraft: false,
  mergeable: 'MERGEABLE',
  reviewDecision: 'APPROVED',
  author: { login: 'ana' },
  labels: { nodes: ['queue repaired', ...labels].map((name) => ({ name })) },
  timelineItems: { nodes: put.map(([name, hours, login]) => ({ createdAt: ago(hours), actor: login ? { login } : null, label: { name } })) },
  reviews: {
    nodes: approvals.map(([login, hours, __typename = 'User']) => ({ submittedAt: ago(hours), author: login ? { login, __typename } : null })),
  },
  commits: { nodes: [{ commit: { statusCheckRollup: checks ? { state: checks } : null } }] },
  ...over,
})

/** One where somebody wrote something, as [what, hours ago, login]. Without a login it was the bot. */
export const triedNode = (...comments: [string, number, (string | null)?][]) => ({
  comments: { nodes: comments.map(([body, hours, login = BOT]) => ({ createdAt: ago(hours), body, author: login ? { login } : null })) },
})

interface World {
  /** The ones that the bot repaired, and the ones that it tried and could not. */
  repaired?: { open?: object[]; closed?: object[]; tried?: object[] }
  /** The pull requests of each page of the search. */
  pages?: object[][]
  /** The checks of each pull request. The others have none. */
  checks?: Record<number, object[]>
  state?: string | null
  lastMergeAt?: string | null
}

/** GitHub, for the questions of the queue. What it was asked stays in `asked`. */
export function githubQueue({ pages = [[]], checks = {}, state = '{}', lastMergeAt = ago(1), repaired = {} }: World) {
  const asked: { q?: string; number?: number; after?: string | null; branch?: string }[] = []
  const answer = (address: string, init?: RequestInit): Response | null => {
    if (!address.endsWith('/graphql')) return null
    const { query, variables } = JSON.parse(String(init?.body))
    if (query.includes('merge-queue-state')) {
      asked.push(variables)
      const index = Number(variables.after ?? 0)
      return Response.json({
        data: {
          repository: { ref: lastMergeAt ? { target: { committedDate: lastMergeAt } } : null, object: state === null ? null : { text: state } },
          search: { pageInfo: { hasNextPage: index + 1 < pages.length, endCursor: String(index + 1) }, nodes: pages[index] },
        },
      })
    }
    if (variables.q?.includes('label:"queue repaired"')) {
      asked.push(variables)
      const { open, closed, tried } = repaired
      const nodes = (variables.q.includes('in:comments') ? tried : variables.q.includes('is:open') ? open : closed) ?? []
      return Response.json({ data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } })
    }
    if (!query.includes('contexts(')) return null
    asked.push(variables)
    const contexts = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: checks[variables.number] ?? [] }
    return Response.json({
      data: { repository: { pullRequest: { commits: { nodes: [{ commit: { statusCheckRollup: { contexts } } }] } } } },
    })
  }
  return { asked, answer }
}
