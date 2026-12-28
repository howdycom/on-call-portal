import { blockLabelOf } from './merge-queue.ts'
import type { QueueSettings } from './settings.ts'
import type { Distribution, MergedPull, OpenPull, Release, Waiting } from './types.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR

export function distribution(values: number[]): Distribution | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const median =
    sorted.length % 2 === 1 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
  const p90 = sorted[Math.ceil(sorted.length * 0.9) - 1] as number
  return { median, p90, count: sorted.length }
}

const hoursBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / HOUR

export const approvalToMerge = (pulls: MergedPull[]) =>
  distribution(pulls.flatMap((pull) => (pull.approvedAt ? [Math.max(0, hoursBetween(pull.approvedAt, pull.mergedAt))] : [])))

/**
 * Tells when a change reached production. A change ships with the first successful release whose code was cut after the merge.
 * It is null for the ones that did not ship, and for anything merged before the first release on record: the release that
 * shipped it is not known.
 */
export function productionTimes(releases: Release[]): (pull: MergedPull) => string | null {
  const shipped = releases
    .filter((release) => release.result === 'success' && release.finishedAt)
    .sort((a, b) => Date.parse(a.codeCutAt) - Date.parse(b.codeCutAt))
  const known = Date.parse(shipped[0]?.codeCutAt ?? '')
  return ({ mergedAt }) => {
    const merged = Date.parse(mergedAt)
    if (!(merged >= known)) return null
    return shipped.find((release) => Date.parse(release.codeCutAt) >= merged - 60_000)?.finishedAt ?? null
  }
}

export interface PullSignals {
  reviewDecision: string | null
  mergeable: string | null
  checks: string | null
}

const isPending = (checks: string | null) => checks === 'PENDING' || checks === 'EXPECTED'

export function classifyWaiting(signals: PullSignals): { waiting: Waiting; reason: string } {
  if (signals.reviewDecision === 'CHANGES_REQUESTED') return { waiting: 'author', reason: 'Changes requested' }
  if (signals.mergeable === 'CONFLICTING') return { waiting: 'author', reason: 'Merge conflict' }
  if (signals.checks === 'FAILURE' || signals.checks === 'ERROR') return { waiting: 'author', reason: 'Checks failing' }
  if (signals.reviewDecision === 'APPROVED') {
    return isPending(signals.checks)
      ? { waiting: 'merge', reason: 'Approved, checks running or held' }
      : { waiting: 'merge', reason: 'Approved' }
  }
  return { waiting: 'review', reason: 'Needs review' }
}

/** Why a pull request that a person approved is still open. A product without a merge queue has no rules for it. */
export function whyNotMerged(signals: PullSignals, labels: string[], rules: QueueSettings | null): string {
  const { waiting, reason } = classifyWaiting(signals)
  if (waiting === 'author') return reason
  if (rules) {
    const block = blockLabelOf(labels, rules)
    if (block) return `Held by the label ${block}`
    if (!labels.some((name) => name.toLowerCase() === rules.readyLabel.toLowerCase())) return `Needs the label ${rules.readyLabel}`
  }
  if (isPending(signals.checks)) return 'Checks running or held'
  return rules ? 'In the merge queue' : 'Can be merged'
}

export const ageInDays = (pull: OpenPull, now: number) => (now - Date.parse(pull.readyAt)) / DAY

export const AGE_BUCKETS = [
  { label: 'Under 1 day', max: 1 },
  { label: '1 to 3 days', max: 3 },
  { label: '3 to 7 days', max: 7 },
  { label: '1 to 4 weeks', max: 28 },
  { label: 'Over 4 weeks', max: Infinity },
] as const

export const ageBuckets = (pulls: OpenPull[], now: number) =>
  AGE_BUCKETS.map((bucket, index) => {
    const min = AGE_BUCKETS[index - 1]?.max ?? -Infinity
    return {
      label: bucket.label,
      count: pulls.filter((pull) => {
        const age = ageInDays(pull, now)
        return age >= min && age < bucket.max
      }).length,
    }
  })

export interface ReleaseMark {
  left: number
  releases: Release[]
}

/** Joins releases of the same result that would land on top of each other, so none is hidden behind another. */
export function clusterReleases(releases: Release[], position: (time: string) => number, reach: number): ReleaseMark[] {
  const marks: ReleaseMark[] = []
  const last = new Map<Release['result'], ReleaseMark>()
  for (const release of [...releases].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))) {
    const left = position(release.startedAt)
    const near = last.get(release.result)
    if (near && Math.abs(left - near.left) < reach) near.releases.push(release)
    else {
      const mark = { left, releases: [release] }
      marks.push(mark)
      last.set(release.result, mark)
    }
  }
  return marks
}
