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

interface World {
  /** The pull requests of each page of the search. */
  pages?: object[][]
  /** The checks of each pull request. The others have none. */
  checks?: Record<number, object[]>
  state?: string | null
  lastMergeAt?: string | null
}

/** GitHub, for the questions of the queue. What it was asked stays in `asked`. */
export function githubQueue({ pages = [[]], checks = {}, state = '{}', lastMergeAt = ago(1) }: World) {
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
    if (!query.includes('contexts(')) return null
    asked.push(variables)
    const contexts = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: checks[variables.number] ?? [] }
    return Response.json({
      data: { repository: { pullRequest: { commits: { nodes: [{ commit: { statusCheckRollup: { contexts } } }] } } } },
    })
  }
  return { asked, answer }
}
