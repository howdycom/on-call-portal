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
