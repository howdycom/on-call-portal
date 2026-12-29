const MINUTE = 60_000

export function isZone(name: string): boolean {
  try {
    return name !== '' && Boolean(new Intl.DateTimeFormat('en-US', { timeZone: name }))
  } catch {
    return false
  }
}

/** Minutes that a time zone is ahead of UTC at a moment. It changes during the year where clocks do. */
export function offsetAt(time: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  }).formatToParts(new Date(time))
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  const clock = Date.UTC(read('year'), read('month') - 1, read('day'), read('hour'), read('minute'))
  return Math.round((clock - Math.floor(time / MINUTE) * MINUTE) / MINUTE)
}

/** The moment when the clocks of a zone show an hour of a day, such as 9 on 2026-12-28. */
export function momentOf(day: string, hour: number, zone: string): number {
  const clock = Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)
  const near = clock - offsetAt(clock, zone) * MINUTE
  return clock - offsetAt(near, zone) * MINUTE
}

/** What the clocks of a zone show at a moment. It is read with the UTC methods of the date. */
export const clockIn = (time: number, zone: string): Date => new Date(time + offsetAt(time, zone) * MINUTE)

/** The day that it is in a zone at a moment, such as 2026-12-28. */
export const dayIn = (time: number, zone: string): string => clockIn(time, zone).toISOString().slice(0, 10)

/** Whether the clocks of a zone are out of working hours, which is also the whole weekend. */
export function isAfterHours(time: number, zone: string, { from, to }: { from: number; to: number }): boolean {
  const clock = clockIn(time, zone)
  const weekend = [0, 6].includes(clock.getUTCDay())
  return weekend || clock.getUTCHours() >= from || clock.getUTCHours() < to
}

/** "America/New_York" as people say it: "New York time". */
export const zoneLabel = (zone: string): string => {
  const city = (zone.split('/').at(-1) as string).replaceAll('_', ' ')
  return zone.includes('/') ? `${city} time` : city
}
