import { PULL_WINDOW_DAYS, TIME_ZONE, TREND_WEEKS } from './config.ts'
import { distribution, productionTimes } from './pull-math.ts'
import { dayKey, recentDays } from './sources/github.ts'
import type { Distribution, MergedPull, OpenPull, Release, Todo } from './types.ts'
import { clockIn } from './zone.ts'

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
/** The part of the changes that is taken as the typical ones: the closest to the median. */
const TYPICAL_PART = 0.25
/** With changes of fewer days, such as three Thursdays, one bad week would speak for all of them. */
const DAYS_TO_TELL = 5
/** A day or an hour is slow when the wait is this many times the shortest one, and longer by an hour or more. */
const SLOW = 2
const SLOW_HOURS = 1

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
  /** The day when it was ready for review, and what the clocks showed when it was merged. */
  readyDay: string
  merged: Date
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
    return [{ day: dayKey(end), readyDay: dayKey(pull.readyAt), merged: clockIn(mergedAt, TIME_ZONE), hours, total: sum(hours) }]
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

/** A part of the way of a typical change, with its hours. The approvals go together. */
export interface Part {
  name: 'Review' | 'Merge' | 'Release'
  hours: number
}

/** Seven days that end on one of them. */
export interface Week {
  from: string
  to: string
  changes: number
  /** Null when there are too few to tell. */
  median: number | null
}

/** The changes of one day of the week, or of some hours of the day. */
export interface Moment {
  name: string
  changes: number
  /** Null when there are too few to tell. */
  median: number | null
  slow: boolean
}

export interface Moments {
  /** From ready for review to production, by the day of the week when it was ready. */
  ready: Moment[]
  /** The wait for a release, by the hour of the merge. */
  merged: Moment[]
}

export interface Times {
  /** From ready for review to production, for what reached it in the last two weeks. */
  total: Distribution
  /** The same for the weeks before. */
  before: Distribution | null
  /** Null when there are too few to tell. */
  change: 'slower' | 'faster' | 'same' | null
  steps: Step[]
  /** Where the typical time goes. */
  route: Part[]
  /** The last seven days, as they were at the end of each day. Each one has all the days of the week, so none stands out. */
  trend: Week[]
  /** Null when some day of the week has too few to tell. */
  moments: Moments | null
}

function changeBetween(now: Distribution, before: Distribution | null): Times['change'] {
  if (!before || Math.min(now.count, before.count) < ENOUGH) return null
  const [low, high] = [now.median, before.median].sort((a, b) => a - b) as [number, number]
  if (high - low < CLEAR_HOURS || high < low * CLEAR_CHANGE) return 'same'
  return now.median > before.median ? 'slower' : 'faster'
}

const medianOf = (values: number[]) => (distribution(values) as Distribution).median

/**
 * The medians of the steps do not add up to the median of the whole way. So this takes the changes that are the closest to that
 * one, and shares its hours as they did.
 */
function routeOf(trips: Trip[], typical: number): Part[] {
  const far = ({ total }: Trip) => Math.abs(total - typical)
  const closest = [...trips].sort((a, b) => far(a) - far(b)).slice(0, Math.ceil(trips.length * TYPICAL_PART))
  const spent = STEPS.map((_, step) => sum(closest.map(({ hours }) => hours[step] as number))) as [number, number, number, number]
  const share = typical / Math.max(sum(spent), Number.MIN_VALUE)
  const [first, another, merge, release] = spent
  return [
    { name: 'Review', hours: (first + another) * share },
    { name: 'Merge', hours: merge * share },
    { name: 'Release', hours: release * share },
  ]
}

const WORK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']
const HOURS = [
  { name: 'Before 9:00', from: 0, to: 9 },
  { name: '9:00 to 13:00', from: 9, to: 13 },
  { name: '13:00 to 17:00', from: 13, to: 17 },
  { name: 'After 17:00', from: 17, to: 24 },
]
/** The number of a day in its week, where Monday is 1. */
const weekdayOf = (day: string) => new Date(day).getUTCDay()

function compared(groups: { name: string; waits: { day: string; hours: number }[] }[]): Moment[] {
  const moments = groups.map(({ name, waits }) => {
    const enough = waits.length >= ENOUGH && new Set(waits.map(({ day }) => day)).size >= DAYS_TO_TELL
    return { name, changes: waits.length, median: enough ? medianOf(waits.map(({ hours }) => hours)) : null }
  })
  const shortest = Math.min(...moments.flatMap(({ median }) => median ?? []))
  return moments.map((moment) => ({
    ...moment,
    slow: moment.median !== null && moment.median >= shortest * SLOW && moment.median - shortest >= SLOW_HOURS,
  }))
}

/** What changes the wait, apart from the change itself. A weekend is long, and after some hour no release goes out. */
function momentsOf(trips: Trip[]): Moments | null {
  const ready = compared(
    WORK_DAYS.map((name, index) => ({
      name,
      waits: trips.filter(({ readyDay }) => weekdayOf(readyDay) === index + 1).map((trip) => ({ day: trip.readyDay, hours: trip.total })),
    })),
  )
  if (ready.some(({ median }) => median === null)) return null
  // What is merged from Friday on waits for the weekend, whatever the hour is.
  const early = trips.filter(({ merged }) => merged.getUTCDay() >= 1 && merged.getUTCDay() <= 4)
  const merged = HOURS.map(({ name, from, to }) => ({
    name,
    waits: early
      .filter((trip) => trip.merged.getUTCHours() >= from && trip.merged.getUTCHours() < to)
      .map((trip) => ({ day: trip.merged.toISOString().slice(0, 10), hours: trip.hours[3] as number })),
  }))
  return { ready, merged: compared(merged) }
}

/**
 * How long changes take to reach production. Each one counts in the week when it got there, because the ones that are still
 * waiting for a release have no time yet, and leaving them out would make the last days look fast.
 * The last two weeks end today. Null when nothing got there in them.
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
    route: routeOf(latest, total.median),
    trend: days.slice(WEEK_DAYS - 1).map((to, index) => {
      const from = days[index] as string
      const own = trips.filter(({ day }) => day >= from && day <= to).map((trip) => trip.total)
      return { from, to, changes: own.length, median: own.length < ENOUGH_IN_A_WEEK ? null : medianOf(own) }
    }),
    moments: momentsOf(trips),
  }
}

/** The weeks of a trend that follow each other without sharing a day. The last one ends today. */
export const weeksOf = (trend: Week[]): Week[] => trend.filter((_, index) => index % WEEK_DAYS === 0)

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
