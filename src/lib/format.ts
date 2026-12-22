import { TIME_ZONE } from './config.ts'
import { offsetAt } from './zone.ts'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' })
const dayClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})
const shortDay = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, day: 'numeric', month: 'short' })
const number = new Intl.NumberFormat('en-US')

export const formatClock = (time: string | number) => clock.format(new Date(time))
export const formatDayClock = (time: string | number) => dayClock.format(new Date(time))
export const formatDay = (time: string | number) => shortDay.format(new Date(time))
export const formatNumber = (value: number) => number.format(value)
export const plural = (count: number, one: string, many = `${one}s`) => `${formatNumber(count)} ${count === 1 ? one : many}`

export const formatPercent = (ratio: number) => {
  const percent = ratio * 100
  if (percent > 0 && percent < 0.1) return 'under 0.1%'
  return `${percent < 10 ? percent.toFixed(1).replace(/\.0$/, '') : Math.round(percent)}%`
}

export function formatAgo(time: string | number, now: number): string {
  const elapsed = now - new Date(time).getTime()
  if (elapsed < MINUTE) return 'just now'
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`
  if (elapsed < 2 * DAY) return `${Math.floor(elapsed / HOUR)} h ago`
  return `${Math.floor(elapsed / DAY)} days ago`
}

export function formatDuration(hours: number): string {
  if (hours < 1 / 60) return 'under 1 min'
  if (hours < 1) return `${Math.round(hours * 60)} min`
  if (hours < 48) return `${hours < 10 ? hours.toFixed(1).replace(/\.0$/, '') : Math.round(hours)} h`
  const days = hours / 24
  return `${days < 10 ? days.toFixed(1).replace(/\.0$/, '') : Math.round(days)} days`
}

const pad = (value: number) => String(value).padStart(2, '0')
/** "One, two and three". */
export const list = (items: string[]) =>
  items.length < 2 ? items.join() : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
const isNumberList = (field: string) => /^\d+(,\d+)*$/.test(field)
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY_MINUTES = 24 * 60

/** Minutes to add to a clock time in one zone to read it in another, today. */
export const zoneShift = (from: string, to: string, now: number): number => offsetAt(now, to) - offsetAt(now, from)

function describeOne(expression: string, shift: number): string {
  const [minute = '', hour = '', day = '', month = '', weekday = ''] = expression.trim().split(/\s+/)
  if (day !== '*' || month !== '*') return expression
  const known = weekday === '*' || weekday === '1-5' || /^[0-7]$/.test(weekday)
  if (!known) return expression
  const onDays = weekday === '*' ? '' : weekday === '1-5' ? ' on weekdays' : ` on ${WEEKDAYS[Number(weekday) % 7]}s`
  const step = minute.match(/^\*\/(\d+)$/)?.[1]
  if (hour === '*' && (minute === '*' || step === '1')) return `Every minute${onDays}`
  if (hour === '*' && step) return `Every ${step} min${onDays}`
  if (hour === '*' && /^\d+$/.test(minute)) return `Every hour${onDays}`
  if (hour === '*' && isNumberList(minute)) return `${minute.split(',').length} times an hour${onDays}`
  const hourStep = hour.match(/^\*\/(\d+)$/)?.[1]
  if (hourStep && /^\d+$/.test(minute)) return `Every ${hourStep} h${onDays}`
  if (isNumberList(hour) && /^\d+$/.test(minute)) {
    const times = hour.split(',').map((value) => Number(value) * 60 + Number(minute) + shift)
    const dayShifts = new Set(times.map((time) => Math.floor(time / DAY_MINUTES)))
    const [moved] = [...dayShifts] as [number]
    if (weekday !== '*' && (dayShifts.size > 1 || (weekday === '1-5' && moved !== 0))) return expression
    const days = weekday === '*' ? 'Daily' : weekday === '1-5' ? 'Weekdays' : `${WEEKDAYS[(Number(weekday) + moved + 7) % 7]}s`
    const clocks = times.map((time) => ((time % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES).sort((a, b) => a - b)
    return `${days} at ${list(clocks.map((time) => `${pad(Math.floor(time / 60))}:${pad(time % 60)}`))}`
  }
  return expression
}

export function describeSchedule(schedule: string, zone: string | null, now: number): string {
  const shift = zone ? zoneShift(zone, TIME_ZONE, now) : 0
  return schedule
    .split(' | ')
    .map((expression) => describeOne(expression, shift))
    .join('; ')
}

/** "Slower than before (14 h)": the change in words, or that there is hardly any. */
export function describeChange(hours: number, before: number | null): string {
  if (before === null) return 'No earlier data'
  const change = hours - before
  if (Math.abs(change) <= Math.max(before * 0.1, 1 / 60)) return `About the same as before (${formatDuration(before)})`
  return `${change > 0 ? 'Slower' : 'Faster'} than before (${formatDuration(before)})`
}
