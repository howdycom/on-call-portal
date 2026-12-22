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

export const readyToMerge = (pulls: MergedPull[]) =>
  distribution(pulls.map((pull) => Math.max(0, hoursBetween(pull.readyAt, pull.mergedAt))))

export const approvalToMerge = (pulls: MergedPull[]) =>
  distribution(pulls.flatMap((pull) => (pull.approvedAt ? [Math.max(0, hoursBetween(pull.approvedAt, pull.mergedAt))] : [])))

/**
 * A change ships with the first successful release whose code was cut after the merge. Unshipped changes are left out, and so
 * is anything merged before the first release on record: the release that shipped it is not known.
 */
export function mergeToProduction(pulls: MergedPull[], releases: Release[]): Distribution | null {
  const shipped = releases
    .filter((release) => release.result === 'success' && release.finishedAt)
    .sort((a, b) => Date.parse(a.codeCutAt) - Date.parse(b.codeCutAt))
  const known = Date.parse(shipped[0]?.codeCutAt ?? '')
  return distribution(
    pulls.flatMap((pull) => {
      if (!(Date.parse(pull.mergedAt) >= known)) return []
      const release = shipped.find((candidate) => Date.parse(candidate.codeCutAt) >= Date.parse(pull.mergedAt) - 60_000)
      return release?.finishedAt ? [Math.max(0, hoursBetween(pull.mergedAt, release.finishedAt))] : []
    }),
  )
}

export interface PullSignals {
  reviewDecision: string | null
  mergeable: string | null
  checks: string | null
}

export function classifyWaiting(signals: PullSignals): { waiting: Waiting; reason: string } {
  if (signals.reviewDecision === 'CHANGES_REQUESTED') return { waiting: 'author', reason: 'Changes requested' }
  if (signals.mergeable === 'CONFLICTING') return { waiting: 'author', reason: 'Merge conflict' }
  if (signals.checks === 'FAILURE' || signals.checks === 'ERROR') return { waiting: 'author', reason: 'Checks failing' }
  if (signals.reviewDecision === 'APPROVED') {
    return signals.checks === 'PENDING' || signals.checks === 'EXPECTED'
      ? { waiting: 'merge', reason: 'Approved, checks running or held' }
      : { waiting: 'merge', reason: 'Approved' }
  }
  return { waiting: 'review', reason: 'Needs review' }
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
