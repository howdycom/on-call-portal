const MINUTE = 60_000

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

/** The day that it is in a zone at a moment, such as 2026-12-28. */
export const dayIn = (time: number, zone: string): string =>
  new Date(time + offsetAt(time, zone) * MINUTE).toISOString().slice(0, 10)

/** "America/New_York" as people say it: "New York time". */
export const zoneLabel = (zone: string): string => {
  const city = (zone.split('/').at(-1) as string).replaceAll('_', ' ')
  return zone.includes('/') ? `${city} time` : city
}
