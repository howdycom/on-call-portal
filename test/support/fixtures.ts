import type { AlertGroup, SlackAlert } from '../../src/lib/on-call/alerts.ts'
import type { OnCallState } from '../../src/lib/on-call/types.ts'
import type { WorkflowRun } from '../../src/lib/sources/github-client.ts'
import type {
  DatabaseHealth,
  EndpointCheck,
  FailingMonitor,
  Finding,
  MergedPull,
  OpenPull,
  Release,
  ReleaseInfo,
  ReleaseStage,
  ServiceHealth,
  Snapshot,
  TaskHealth,
  TrackedError,
} from '../../src/lib/types.ts'
import { TIME_ZONE } from '../../src/lib/config.ts'
import { addDays } from '../../src/lib/on-call/schedule.ts'
import { momentOf } from '../../src/lib/zone.ts'

/** A Tuesday at 11:00 in Buenos Aires. */
export const NOW = Date.parse('2026-12-22T14:00:00Z')
export const HOUR = 3_600_000
export const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString()

export const ok = <T>(data: T, refreshError?: string): Snapshot<T> => ({
  state: 'ok',
  data,
  at: NOW - 60_000,
  ...(refreshError ? { refreshError } : {}),
})
export const broken = (error: string): Snapshot<never> => ({ state: 'error', error, at: NOW })

/** This week Ana is on call, Beto is the backup and Caro runs the releases. Caro has no Slack ID and no email. */
export const team = (over: Partial<OnCallState> = {}): OnCallState => ({
  version: 3,
  people: [
    { id: 'ana', name: 'Ana Paz', slackId: 'UANA00001', email: 'ana@acme.test', lead: true },
    { id: 'beto', name: 'Beto Ruiz', slackId: 'UBETO0001', email: 'beto@acme.test', lead: false },
    { id: 'caro', name: 'Caro Sosa', slackId: null, email: null, lead: false },
  ],
  rotations: [{ from: '2026-12-21', onCall: ['ana', 'beto', 'caro'], releases: ['caro', 'ana', 'beto'] }],
  confirmed: true,
  covers: [],
  changes: [],
  sent: [],
  seen: {},
  found: {},
  phones: {},
  calls: null,
  ...over,
})

export const release = (over: Partial<Release> = {}): Release => ({
  id: 'r1',
  label: 'v1',
  sha: 'aaaaaaa1111',
  startedAt: ago(5),
  startKnown: true,
  finishedAt: ago(4),
  codeCutAt: ago(5),
  result: 'success',
  by: 'ana',
  url: 'https://github.test/runs/1',
  ...over,
})

export const releaseInfo = (over: Partial<ReleaseInfo> = {}): ReleaseInfo => ({
  product: 'studio',
  releases: [release()],
  failedAttempts: [],
  waiting: { total: 0, oldestAt: null, changes: [], url: 'https://github.test/compare' },
  lock: { locked: false, detail: 'Merges are open', url: null },
  ...over,
})

export const stage = (over: Partial<ReleaseStage> = {}): ReleaseStage => ({
  product: 'studio',
  state: 'idle',
  badge: 'Nothing in progress',
  title: 'No release is in progress',
  detail: 'Nothing is stopping it.',
  since: null,
  steps: [],
  link: null,
  target: null,
  opensAt: null,
  pausesMerges: false,
  ...over,
})

export const endpoint = (over: Partial<EndpointCheck> = {}): EndpointCheck => ({
  product: 'studio',
  name: 'Web',
  url: 'https://studio.example.com/api/health',
  up: true,
  status: 200,
  ms: 120,
  note: null,
  ...over,
})

/** A service with the errors and requests given for each of its last hours, the newest at the end. */
export const service = (
  over: Partial<ServiceHealth> = {},
  hours: [requests: number, errors: number][] = [[100, 0]],
): ServiceHealth => ({
  product: 'studio',
  name: 'studio-web',
  ready: true,
  deployedAt: ago(30),
  requests: hours.reduce((sum, [requests]) => sum + requests, 0),
  errors: hours.reduce((sum, [, errors]) => sum + errors, 0),
  hours: hours.map(([requests, errors], index) => ({ start: ago(hours.length - index), requests, errors })),
  url: 'https://console.test/service',
  ...over,
})

/** A service that had errors, and none in its last hours. */
export const recovered = (over: Partial<ServiceHealth> = {}) =>
  service(over, [[1000, 50], [100, 0], [100, 0], [100, 0]])

export const task = (over: Partial<TaskHealth> = {}): TaskHealth => ({
  product: 'studio',
  name: 'studio-thumbnails',
  schedule: '*/15 * * * *',
  scheduleZone: 'UTC',
  paused: false,
  lastRunAt: ago(1),
  lastResult: 'success',
  failingStreak: 0,
  streakCapped: false,
  streakSince: null,
  lastSuccessAt: ago(1),
  url: 'https://console.test/task',
  ...over,
})

export const database = (over: Partial<DatabaseHealth> = {}): DatabaseHealth => ({
  product: 'studio',
  name: 'studio-postgres-production',
  engine: 'PostgreSQL 18',
  running: true,
  cpu: 0.2,
  disk: 0.3,
  url: 'https://console.test/database',
  ...over,
})

export const health = (over: Record<string, Snapshot<unknown>> = {}) =>
  ({
    endpoints: ok([endpoint()]),
    services: ok([service()]),
    tasks: ok([task()]),
    databases: ok([database()]),
    ...over,
  }) as {
    endpoints: Snapshot<EndpointCheck[]>
    services: Snapshot<ServiceHealth[] | null>
    tasks: Snapshot<TaskHealth[] | null>
    databases: Snapshot<DatabaseHealth[]>
  }

export const finding = (over: Partial<Finding> = {}): Finding => ({
  id: 'task-studio-studio-thumbnails',
  kind: 'task',
  product: 'studio',
  severity: 'critical',
  title: 'The thumbnail task keeps failing',
  detail: 'Its last 4 runs failed.',
  since: ago(2),
  url: 'https://console.test/task',
  linkLabel: 'Open runs',
  part: 'studio-thumbnails',
  does: 'Writes the insights of each call.',
  ...over,
})

export const alert = (over: Partial<SlackAlert> = {}): SlackAlert => ({
  id: 'C1-1',
  key: 'sentry-1',
  product: 'shop',
  source: 'Sentry',
  title: 'Cannot read the profile',
  at: NOW - 2 * HOUR,
  url: 'https://slack.test/1',
  recovered: false,
  warning: false,
  replies: 0,
  eyes: [],
  checks: [],
  names: [],
  hosts: [],
  ...over,
})

export const group = (over: Partial<SlackAlert> = {}, times = 1): AlertGroup => {
  const latest = alert(over)
  return { key: latest.key, latest, earlier: [], times }
}

/** An error that came back a week ago and nobody took. */
export const trackedError = (over: Partial<TrackedError> = {}): TrackedError => ({
  key: 'sentry-1',
  product: 'shop',
  name: 'SHOP-21J',
  title: 'The coupon is applied twice',
  place: '/checkout',
  state: 'back',
  firstSeen: ago(51 * 24),
  lastSeen: ago(0.2),
  total: 410,
  days: [1, 0, 2, 0, 0, 3, 0, 8, 14, 19, 23, 31, 33, 14],
  last24Hours: 31,
  people: 18,
  url: 'https://sentry.test/1',
  ...over,
})

/** Everything that it watches is as bad. For another case, `monitorWith`. */
export const failingMonitor = (over: Partial<Omit<FailingMonitor, 'watched'>> = {}): FailingMonitor => {
  const monitor = {
    key: 'datadog-1',
    product: 'finder' as const,
    title: 'Search takes longer than 3 seconds',
    state: 'failing' as const,
    parts: [],
    since: ago(2),
    url: 'https://datadog.test/1',
    ...over,
  }
  const { state, since } = monitor
  const parts = monitor.parts.length > 0 ? monitor.parts : [null]
  return { ...monitor, watched: parts.map((part) => ({ part, state, since })) }
}

export const mergedPull = (over: Partial<MergedPull> = {}): MergedPull => ({
  product: 'studio',
  number: 10,
  bot: false,
  readyAt: ago(30),
  firstApprovedAt: ago(8),
  approvedAt: ago(8),
  mergedAt: ago(6),
  ...over,
})

export const openPull = (over: Partial<OpenPull> = {}): OpenPull => ({
  product: 'studio',
  number: 20,
  title: 'Add a filter',
  url: 'https://github.test/pull/20',
  author: 'beto',
  bot: false,
  readyAt: ago(20),
  waiting: 'review',
  reason: 'Needs review',
  approved: null,
  ...over,
})

/** What GitHub answers when it is asked for the merges into a branch. */
export const mergesInto = (...merges: { head_sha: string; created_at: string }[]) => ({
  data: {
    repository: {
      pullRequests: { nodes: merges.map(({ head_sha, created_at }) => ({ mergedAt: created_at, mergeCommit: { oid: head_sha } })) },
    },
  },
})

let runs = 1000
/** A finished run of a GitHub workflow that worked. */
export const run = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id: runs++,
  event: 'push',
  status: 'completed',
  conclusion: 'success',
  created_at: ago(3),
  updated_at: ago(2),
  head_sha: 'abcdef1234567',
  html_url: 'https://github.test/run',
  display_title: 'A run',
  actor: { login: 'ana' },
  ...over,
})

/** What GitHub answers when each commit is asked for its suites: the runs that it had, as if all were of one workflow and branch. */
export function suitesOf(query: string, runs: WorkflowRun[], file: string, branch: string) {
  const asked = [...query.matchAll(/(c\d+):object\(oid:"(\w+)"\)/g)].map(([, key, sha]) => [key, sha] as [string, string])
  const suite = (item: WorkflowRun) => ({
    status: item.status.toUpperCase(),
    conclusion: item.conclusion?.toUpperCase() ?? null,
    branch: { name: branch },
    creator: item.actor,
    workflowRun: {
      databaseId: item.id,
      event: item.event,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      url: item.html_url,
      displayTitle: item.display_title,
      workflow: { resourcePath: `/acme/shop/actions/workflows/${file}` },
    },
  })
  const nodesOf = (sha: string) => runs.filter(({ head_sha }) => head_sha === sha).map(suite)
  return { data: { repository: Object.fromEntries(asked.map(([key, sha]) => [key, { checkSuites: { nodes: nodesOf(sha) } }])) } }
}

/** An hour of a day, as the clocks of the portal show it. The days are counted from Monday, 14 December 2026. */
const clock = (day: number, hour: number) =>
  new Date(momentOf(addDays('2026-12-14', day), hour, TIME_ZONE)).toISOString()

/**
 * Four changes for each day of work of some weeks, all ready at 7:00, and merged at 8:00, 9:00, 14:00 and 18:00. The releases
 * go out at 12:00 and at 17:00 on the first days of each week.
 */
export function workWeeks(weeks: number, releaseDays: number) {
  const days = (count: number) =>
    Array.from({ length: weeks }, (_, week) => Array.from({ length: count }, (__, day) => day - week * 7)).flat()
  return {
    changes: days(5).flatMap((day) => [8, 9, 14, 18].map((hour) => ({ readyAt: clock(day, 7), mergedAt: clock(day, hour) }))),
    // The last changes go out on the Monday after them.
    released: [clock(7, 12), ...days(releaseDays).flatMap((day) => [clock(day, 17), clock(day, 12)])],
  }
}
