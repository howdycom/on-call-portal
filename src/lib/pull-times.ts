import { PULL_WINDOW_DAYS, TREND_WEEKS } from './config.ts'
import { approvalToMerge, distribution, productionTimes } from './pull-math.ts'
import { dayKey, recentDays } from './sources/github.ts'
import type { Distribution, MergedPull, OpenPull, Release } from './types.ts'

const HOUR = 3_600_000
const WEEK_DAYS = 7
const STUCK_MS = 24 * HOUR
const WINDOW_WEEKS = PULL_WINDOW_DAYS / WEEK_DAYS

/** With fewer in a week, one slow change moves its median too much to show it. */
const ENOUGH_IN_A_WEEK = 5
/** With fewer on either side, nothing is said about whether it is slower or faster. */
const ENOUGH_TO_COMPARE = 20
/** The median goes up and down from one week to another, so only a change this big counts, and never one of some minutes. */
const CLEAR_CHANGE = 1.5
const CLEAR_HOURS = 0.25

const byPeople = <T extends { bot: boolean }>(pulls: T[]) => pulls.filter((pull) => !pull.bot)

/** The ones that people had merged in the last days. */
export function recentOnes(merged: MergedPull[], now: number): MergedPull[] {
  const firstDay = recentDays(PULL_WINDOW_DAYS, now)[0] as string
  return byPeople(merged).filter((pull) => dayKey(pull.mergedAt) >= firstDay)
}

export interface Step {
  id: 'approved' | 'approvedAgain' | 'merged' | 'production'
  /** How much of all the hours it takes, from 0 to 1. */
  share: number
  median: number
  /** How many of the changes spend more than a minute in it, from 0 to 1. */
  often: number
}

export interface Journey {
  /** From ready for review to production. */
  total: Distribution
  steps: Step[]
}

const STEPS = ['approved', 'approvedAgain', 'merged', 'production'] as const

export const STEP_LABEL: Record<Step['id'], string> = {
  approved: 'Until approved',
  approvedAgain: 'Until approved again',
  merged: 'Until merged',
  production: 'Until in production',
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

/** The hours that a change spent in each step, or null when somebody did not approve it or it is not known to be in production. */
function hoursInSteps(pull: MergedPull, productionAt: string | null): number[] | null {
  if (!pull.firstApprovedAt || !pull.approvedAt || !productionAt) return null
  const merged = Date.parse(pull.mergedAt)
  const moments = [pull.readyAt, pull.firstApprovedAt, pull.approvedAt].map((moment) => Math.min(Date.parse(moment), merged))
  // Some are approved as a draft. No step ends before it starts.
  let last = moments[0] as number
  return [...moments.slice(1), merged, Date.parse(productionAt)].map((moment) => {
    const hours = Math.max(0, moment - last) / HOUR
    last = Math.max(last, moment)
    return hours
  })
}

/** Where the time of the changes goes, from ready for review to production. */
export function journeyOf(pulls: MergedPull[], releases: Release[]): Journey | null {
  const productionAt = productionTimes(releases)
  const trips = pulls.flatMap((pull) => {
    const hours = hoursInSteps(pull, productionAt(pull))
    return hours ? [hours] : []
  })
  const total = distribution(trips.map(sum))
  if (!total) return null
  const all = sum(trips.map(sum)) || 1
  return {
    total,
    steps: STEPS.map((id, index) => {
      const hours = trips.map((trip) => trip[index] as number)
      return {
        id,
        share: sum(hours) / all,
        median: (distribution(hours) as Distribution).median,
        often: hours.filter((value) => value > 1 / 60).length / hours.length,
      }
    }),
  }
}

export interface TrendWeek {
  from: string
  to: string
  merged: number
  /** Null when too few were merged to tell. */
  median: number | null
}

export interface Trend {
  weeks: TrendWeek[]
  /** The last two weeks, and all the ones before them. */
  now: Distribution | null
  before: Distribution | null
  /** Null when there are too few to tell. */
  change: 'slower' | 'faster' | 'same' | null
}

function changeBetween(now: Distribution | null, before: Distribution | null): Trend['change'] {
  if (!now || !before || Math.min(now.count, before.count) < ENOUGH_TO_COMPARE) return null
  const [low, high] = [now.median, before.median].sort((a, b) => a - b) as [number, number]
  if (high - low < CLEAR_HOURS || high < low * CLEAR_CHANGE) return 'same'
  return now.median > before.median ? 'slower' : 'faster'
}

/** How long approved changes took to be merged, week by week. A week is seven days, and the last one ends today. */
export function trendOf(merged: MergedPull[], now: number): Trend {
  const pulls = byPeople(merged)
  const days = recentDays(TREND_WEEKS * WEEK_DAYS, now)
  const weeks = Array.from({ length: TREND_WEEKS }, (_, index) => {
    const from = days[index * WEEK_DAYS] as string
    const to = days[(index + 1) * WEEK_DAYS - 1] as string
    const own = pulls.filter(({ mergedAt }) => dayKey(mergedAt) >= from && dayKey(mergedAt) <= to)
    return { from, to, pulls: own, took: approvalToMerge(own) }
  })
  const tookIn = (some: typeof weeks) => approvalToMerge(some.flatMap((week) => week.pulls))
  const latest = tookIn(weeks.slice(-WINDOW_WEEKS))
  const before = tookIn(weeks.slice(0, -WINDOW_WEEKS))
  return {
    weeks: weeks.map(({ from, to, pulls: own, took }) => ({
      from,
      to,
      merged: own.length,
      median: took && took.count >= ENOUGH_IN_A_WEEK ? took.median : null,
    })),
    now: latest,
    before,
    change: changeBetween(latest, before),
  }
}

export type ApprovedPull = OpenPull & { approved: NonNullable<OpenPull['approved']> }

export interface Approved {
  /** Every one that a person approved and is still open. */
  total: number
  /** The ones that were approved over a day ago, with the oldest first. */
  stuck: ApprovedPull[]
  /** How many are stuck for each reason, with the most common first. */
  reasons: { why: string; count: number }[]
}

export function approvedOf(open: OpenPull[], now: number): Approved {
  const approved = byPeople(open).filter((pull): pull is ApprovedPull => pull.approved !== null)
  const since = (pull: ApprovedPull) => Date.parse(pull.approved.at)
  const stuck = approved.filter((pull) => now - since(pull) >= STUCK_MS).sort((a, b) => since(a) - since(b))
  const reasons = [...new Set(stuck.map((pull) => pull.approved.why))]
    .map((why) => ({ why, count: stuck.filter((pull) => pull.approved.why === why).length }))
    .sort((a, b) => b.count - a.count)
  return { total: approved.length, stuck, reasons }
}
