import { PULL_WINDOW_DAYS, TREND_WEEKS } from './config.ts'
import { distribution, productionTimes } from './pull-math.ts'
import { dayKey, recentDays } from './sources/github.ts'
import type { Distribution, MergedPull, OpenPull, Release, Todo } from './types.ts'

const HOUR = 3_600_000
const WEEK_DAYS = 7
const STUCK_MS = 24 * HOUR

/** With fewer in a week, one slow change moves its median too much to show it. */
const ENOUGH_IN_A_WEEK = 5
/** With fewer, nothing is said about what they wait for, or about whether they are slower or faster. */
export const ENOUGH = 20
/** The median goes up and down from one week to another, so only a change this big counts, and never one of some minutes. */
const CLEAR_CHANGE = 1.5
const CLEAR_HOURS = 0.25

const byPeople = <T extends { bot: boolean }>(pulls: T[]) => pulls.filter((pull) => !pull.bot)

/** The ones that people had merged in the last days. */
export function recentOnes(merged: MergedPull[], now: number): MergedPull[] {
  const firstDay = recentDays(PULL_WINDOW_DAYS, now)[0] as string
  return byPeople(merged).filter((pull) => dayKey(pull.mergedAt) >= firstDay)
}

/** What a change waits for on its way to production, in order. */
export const STEPS = ['First approval', 'Another approval', 'Merge', 'Release'] as const

/** The way of a change from ready for review to production. */
interface Trip {
  /** The day when it reached production. */
  day: string
  /** The hours in each step. */
  hours: number[]
  total: number
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

/** The way of each change that a person approved and that is known to be in production. */
function tripsOf(merged: MergedPull[], releases: Release[]): Trip[] {
  const productionAt = productionTimes(releases)
  return byPeople(merged).flatMap((pull) => {
    const end = productionAt(pull)
    if (!pull.firstApprovedAt || !pull.approvedAt || !end) return []
    const mergedAt = Date.parse(pull.mergedAt)
    // Some are approved as a draft, or after the merge. No step ends before it starts.
    let last = Math.min(Date.parse(pull.readyAt), mergedAt)
    const ends = [pull.firstApprovedAt, pull.approvedAt].map((moment) => Math.min(Date.parse(moment), mergedAt))
    const hours = [...ends, mergedAt, Date.parse(end)].map((moment) => {
      const waited = Math.max(0, moment - last) / HOUR
      last = Math.max(last, moment)
      return waited
    })
    return [{ day: dayKey(end), hours, total: sum(hours) }]
  })
}

export interface Step {
  name: (typeof STEPS)[number]
  median: number
  /** The median of the weeks before. Null when there are too few to compare. */
  before: number | null
  /** In how many of the changes no other step was longer. */
  longestIn: number
}

export interface Week {
  from: string
  to: string
  changes: number
  /** Null when there are too few to tell. */
  median: number | null
}

export interface Times {
  /** From ready for review to production, for what reached it in the last two weeks. */
  total: Distribution
  /** The same for the weeks before. */
  before: Distribution | null
  /** Null when there are too few to tell. */
  change: 'slower' | 'faster' | 'same' | null
  steps: Step[]
  weeks: Week[]
}

function changeBetween(now: Distribution, before: Distribution | null): Times['change'] {
  if (!before || Math.min(now.count, before.count) < ENOUGH) return null
  const [low, high] = [now.median, before.median].sort((a, b) => a - b) as [number, number]
  if (high - low < CLEAR_HOURS || high < low * CLEAR_CHANGE) return 'same'
  return now.median > before.median ? 'slower' : 'faster'
}

const medianOf = (values: number[]) => (distribution(values) as Distribution).median

/**
 * How long changes take to reach production. Each one counts in the week when it got there, because the ones that are still
 * waiting for a release have no time yet, and leaving them out would make the last days look fast.
 * A week is seven days, and the last one ends today. Null when nothing got there in the last two.
 */
export function timesOf(merged: MergedPull[], releases: Release[], now: number): Times | null {
  const trips = tripsOf(merged, releases)
  const days = recentDays(TREND_WEEKS * WEEK_DAYS, now)
  const start = days.at(-PULL_WINDOW_DAYS) as string
  const latest = trips.filter(({ day }) => day >= start)
  const earlier = trips.filter(({ day }) => day < start)
  const total = distribution(latest.map((trip) => trip.total))
  if (!total) return null
  const before = distribution(earlier.map((trip) => trip.total))
  const change = changeBetween(total, before)
  return {
    total,
    before,
    change,
    steps: STEPS.map((name, index) => {
      const took = (some: Trip[]) => medianOf(some.map(({ hours }) => hours[index] as number))
      return {
        name,
        median: took(latest),
        before: change ? took(earlier) : null,
        longestIn: latest.filter(({ hours }) => hours.indexOf(Math.max(...hours)) === index).length,
      }
    }),
    weeks: Array.from({ length: TREND_WEEKS }, (_, index) => {
      const from = days[index * WEEK_DAYS] as string
      const to = days[(index + 1) * WEEK_DAYS - 1] as string
      const own = trips.filter(({ day }) => day >= from && day <= to).map((trip) => trip.total)
      return { from, to, changes: own.length, median: own.length < ENOUGH_IN_A_WEEK ? null : medianOf(own) }
    }),
  }
}

/** The step that is the longest one in most changes. Another one goes with it when it is close. */
export function longestOf(steps: Step[]): Step[] {
  const [first, second] = [...steps].sort((a, b) => b.longestIn - a.longestIn) as [Step, Step]
  return second.longestIn * 2 >= first.longestIn ? [first, second] : [first]
}

export type ApprovedPull = OpenPull & { approved: NonNullable<OpenPull['approved']> }

export interface Approved {
  /** Every one that a person approved and is still open. */
  total: number
  /** The ones that were approved over a day ago, with the oldest first. */
  stuck: ApprovedPull[]
}

const since = (pull: ApprovedPull) => Date.parse(pull.approved.at)

export function approvedOf(open: OpenPull[], now: number): Approved {
  const approved = byPeople(open).filter((pull): pull is ApprovedPull => pull.approved !== null)
  return {
    total: approved.length,
    stuck: approved.filter((pull) => now - since(pull) >= STUCK_MS).sort((a, b) => since(a) - since(b)),
  }
}

export const WHAT_TO_DO: Record<Todo, string> = {
  checks: 'Fix the checks',
  conflict: 'Resolve the conflict',
  label: 'Add the label to merge',
  held: 'See what holds it',
  merge: 'Merge it',
  queued: 'Nothing, the merge queue has it',
}

export interface TodoGroup {
  todo: Todo
  pulls: ApprovedPull[]
}

/** The stuck ones by what to do with them. The biggest group goes first, and the one without anything to do goes last. */
export function groupsOf(stuck: ApprovedPull[]): TodoGroup[] {
  const last = ({ todo }: TodoGroup) => Number(todo === 'queued')
  return (Object.keys(WHAT_TO_DO) as Todo[])
    .map((todo) => ({ todo, pulls: stuck.filter((pull) => pull.approved.todo === todo).sort((a, b) => since(a) - since(b)) }))
    .filter(({ pulls }) => pulls.length > 0)
    .sort((a, b) => last(a) - last(b) || b.pulls.length - a.pulls.length)
}
