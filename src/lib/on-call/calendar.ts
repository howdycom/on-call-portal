import type { Day, Slot } from './types.ts'

/** The days of the schedule, without anything of one company, so the browser can use it too. */

export const SLOTS: Slot[] = ['onCall', 'releases', 'backup']
export const SLOT_LABEL: Record<Slot, string> = { onCall: 'On call', backup: 'Backup', releases: 'Releases' }

const DAY_MS = 86_400_000
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const toDay = (time: number): Day => new Date(time).toISOString().slice(0, 10)
const toTime = (day: Day) => Date.parse(`${day}T00:00:00Z`)

export const isDay = (value: unknown): value is Day =>
  typeof value === 'string' && DAY_PATTERN.test(value) && !Number.isNaN(toTime(value)) && toDay(toTime(value)) === value
export const addDays = (day: Day, days: number): Day => toDay(toTime(day) + days * DAY_MS)
export const daysBetween = (from: Day, to: Day) => Math.round((toTime(to) - toTime(from)) / DAY_MS)
export const mondayOf = (day: Day): Day => addDays(day, -((new Date(toTime(day)).getUTCDay() + 6) % 7))

const SHORT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })
const WITH_WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' })
export const dayLabel = (day: Day) => WITH_WEEKDAY.format(toTime(day))
export const rangeLabel = (from: Day, to: Day) => {
  if (from === to) return dayLabel(from)
  const sameMonth = from.slice(0, 7) === to.slice(0, 7)
  return `${sameMonth ? Number(from.slice(8)) : SHORT.format(toTime(from))} – ${SHORT.format(toTime(to))}`
}
