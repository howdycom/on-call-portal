/** The id that the configuration gives to a product. */
export type ProductId = string

export type Snapshot<T> =
  | { state: 'ok'; data: T; at: number; refreshError?: string }
  | { state: 'error'; error: string; at: number }

export type ReleaseResult = 'success' | 'failure' | 'running' | 'cancelled'

export interface Release {
  id: string
  label: string
  sha: string
  startedAt: string
  startKnown: boolean
  finishedAt: string | null
  codeCutAt: string
  result: ReleaseResult
  by: string | null
  url: string
}

export interface WaitingChange {
  sha: string
  title: string
  author: string | null
  at: string
  url: string
}

export interface ReleaseInfo {
  product: ProductId
  releases: Release[]
  failedAttempts: Release[]
  waiting: { total: number; oldestAt: string | null; changes: WaitingChange[]; url: string }
  lock: {
    locked: boolean
    detail: string
    url: string | null
    /** When the last lock let go, if the way of releasing keeps a record of it. */
    openSince?: string | null
  }
}

export interface StageStep {
  label: string
  state: 'done' | 'current' | 'blocked' | 'todo'
}

export type StageState = 'failed' | 'blocked' | 'waiting' | 'running' | 'idle'

/** Where the next release of a product is, and what it needs to move on. */
export interface ReleaseStage {
  product: ProductId
  state: StageState
  badge: string
  title: string
  detail: string
  since: string | null
  steps: StageStep[]
  link: { label: string; url: string } | null
  target: { label: string; sha: string } | null
  opensAt: string | null
  pausesMerges: boolean
}

export type PullState = 'live' | 'leaving' | 'merged' | 'open' | 'closed'

export interface PullAnswer {
  product: ProductId
  number: number
  title: string
  url: string
  author: string | null
  state: PullState
  badge: string
  detail: string
  link: { label: string; url: string } | null
  updatedAt: string
}

export interface EndpointCheck {
  product: ProductId
  name: string
  url: string
  up: boolean
  status: number | null
  ms: number
  note: string | null
}

export interface HourBucket {
  start: string
  requests: number
  errors: number
}

export interface ServiceHealth {
  product: ProductId
  name: string
  ready: boolean
  deployedAt: string | null
  requests: number
  errors: number
  hours: HourBucket[]
  url: string
}

export interface TaskHealth {
  product: ProductId
  name: string
  schedule: string | null
  scheduleZone: string | null
  paused: boolean
  lastRunAt: string | null
  lastResult: 'success' | 'failure' | 'running' | 'unknown'
  failingStreak: number
  streakCapped: boolean
  streakSince: string | null
  lastSuccessAt: string | null
  url: string
}

export interface DatabaseHealth {
  product: ProductId
  name: string
  engine: string
  running: boolean
  cpu: number | null
  disk: number | null
  url: string
}

export type Waiting = 'author' | 'review' | 'merge'

/** What an approved pull request needs to be merged. Nobody has to do anything about the ones in the merge queue. */
export type Todo = 'checks' | 'conflict' | 'label' | 'held' | 'merge' | 'queued'

export interface OpenPull {
  product: ProductId
  number: number
  title: string
  url: string
  author: string | null
  bot: boolean
  readyAt: string
  waiting: Waiting
  reason: string
  /** Since when a person has approved it, and why it is not merged yet. Null when it is not approved, or when it goes to another branch. */
  approved: { at: string; todo: Todo; why: string } | null
}

/** A pull request in a merge queue, with why it has that place or why it cannot go in. */
export interface QueuedPull {
  number: number
  title: string
  url: string
  author: string | null
  reason: string
}

export interface MergeQueue {
  product: ProductId
  /** The one that has the turn, and since when. */
  merging: (QueuedPull & { since: string | null }) | null
  /** The ones that can go in, in the order in which the queue will take them. */
  next: QueuedPull[]
  /** The ones that the queue passes over until somebody fixes them. */
  skipped: QueuedPull[]
  /** Since when something could have been merged. Null when nothing waits. */
  waitingSince: string | null
  lastMergeAt: string | null
  url: string
}

/** One that a bot fixed so that the queue can take it, and what it still needs from a person. */
export interface RepairedPull extends QueuedPull {
  repairedAt: string | null
}

/** One that was merged after a bot fixed it. */
export interface MergedRepair extends Omit<QueuedPull, 'reason'> {
  repairedAt: string
  mergedAt: string
  /** Whether the bot held it, so that somebody read the change before the merge. */
  held: boolean
  /** Whether a person approved it between the repair and the merge. */
  approved: boolean
}

/** The ones that wait can be from any day. The rest is about the repairs of the last days. */
export interface Repairs {
  product: ProductId
  /** The open ones that are not in the queue, with the one that waits the longest first. */
  waiting: RepairedPull[]
  repaired: number
  /** The ones that the bot tried to repair and could not. */
  failed: number
  /** With the newest first. */
  merged: MergedRepair[]
  /** Closed without a merge. */
  closed: number
}

export interface MergedPull {
  product: ProductId
  number: number
  bot: boolean
  readyAt: string
  firstApprovedAt: string | null
  /** The last approval. It is another one when somebody approved it again after more changes. */
  approvedAt: string | null
  mergedAt: string
}

export interface Distribution {
  median: number
  p90: number
  count: number
}

export type Severity = 'critical' | 'warning' | 'recovered'

export type ProductState = 'problem' | 'check' | 'clear' | 'partial' | 'unknown'

export interface Gap {
  product: ProductId
  source: string
  detail: string
}

export type FindingKind = 'site' | 'service' | 'errors' | 'task' | 'database' | 'release' | 'stage' | 'queue'

export interface Finding {
  id: string
  kind: FindingKind
  product: ProductId
  severity: Severity
  title: string
  detail: string
  since: string | null
  sinceAtLeast?: boolean
  url: string | null
  linkLabel: string
  /** The technical name, when the title says it in plain words. */
  part?: string | null
  /** What that part does for people. */
  does?: string | null
}

/** What Sentry says about an error: new, back after somebody closed it, happening more than usual, or known for a while. */
export type ErrorState = 'new' | 'back' | 'growing' | 'known'

/** An error that is open in Sentry. Its key is the one of its alert in Slack. */
export interface TrackedError {
  key: string
  product: ProductId
  /** The short name that Sentry gives to it. */
  name: string
  title: string
  /** The page or the function where it happens, if Sentry knows. */
  place: string | null
  state: ErrorState
  firstSeen: string
  lastSeen: string
  total: number
  /** How many times each day, for the last 14, with today at the end. */
  days: number[]
  last24Hours: number
  /** How many people it reached in the last 14 days. Zero can also mean that the product does not tell Sentry who they are. */
  people: number
  url: string
}

/** Without data, nobody knows if what it watches is well. */
export type MonitorState = 'failing' | 'warning' | 'noData'

/** One of the things that a monitor watches, when it is not well. Without a part, it is the whole monitor. */
export interface Watched {
  part: string | null
  state: MonitorState
  since: string | null
}

/** A monitor of Datadog that does not say that everything is well. Its key is the beginning of the one of its alerts in Slack. */
export interface FailingMonitor {
  key: string
  product: ProductId
  title: string
  state: MonitorState
  /** Which ones fail, when it watches several. */
  parts: string[]
  since: string | null
  url: string
  /** Everything that is not well, also what is not as bad as the worst. */
  watched: Watched[]
}
