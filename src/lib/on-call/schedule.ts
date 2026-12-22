import { SETTINGS, TIME_ZONE } from '../config.ts'
import { dayIn, momentOf } from '../zone.ts'
import { addDays, daysBetween, mondayOf } from './calendar.ts'
import type { Cover, Day, OnCallState, Person, Rotation, Segment, Slot, Week } from './types.ts'

export * from './calendar.ts'

export const HANDOVER_HOUR = SETTINGS.onCall.handoverHour
export const HANDOVER_LABEL = `${String(HANDOVER_HOUR).padStart(2, '0')}:00`
export const MAX_WEEKS_AHEAD = 26

/** The moment a shift day begins. */
export const startOf = (day: Day) => momentOf(day, HANDOVER_HOUR, TIME_ZONE)

/** The shift running at a moment: before the handover hour it is still yesterday's. */
export function shiftDay(now: number): Day {
  const today = dayIn(now, TIME_ZONE)
  return now < startOf(today) ? addDays(today, -1) : today
}

const rotationOn = (state: OnCallState, day: Day): Rotation | null => state.rotations.findLast((item) => item.from <= day) ?? null

const turn = (rotation: Rotation, day: Day, size: number) => Math.floor(daysBetween(rotation.from, day) / 7) % size

const coverOn = (state: OnCallState, slot: Slot, day: Day): Cover | null =>
  state.covers.findLast((cover) => cover.slot === slot && cover.from <= day && day <= cover.to) ?? null

/**
 * Who the rotation puts there. The backup is the next person in line who is not on call that day. If there is somebody
 * else, it is neither who runs the releases nor who handed the day over, because that person is probably away.
 */
export function scheduledOn(state: OnCallState, slot: Slot, day: Day): string | null {
  const rotation = rotationOn(state, day)
  if (!rotation) return null
  const line = slot === 'releases' ? rotation.releases : rotation.onCall
  if (line.length === 0) return null
  const at = turn(rotation, day, line.length)
  if (slot !== 'backup') return line[at] as string
  const onCall = personOn(state, 'onCall', day)
  const releases = personOn(state, 'releases', day)
  const free = line.map((_, index) => line[(at + 1 + index) % line.length]).filter((id) => id !== onCall)
  const present = free.filter((id) => id !== line[at])
  return present.find((id) => id !== releases) ?? present[0] ?? free[0] ?? null
}

export const personOn = (state: OnCallState, slot: Slot, day: Day): string | null =>
  coverOn(state, slot, day)?.personId ?? scheduledOn(state, slot, day)

export function segmentsOf(state: OnCallState, slot: Slot, monday: Day): Segment[] {
  const segments: Segment[] = []
  for (let index = 0; index < 7; index += 1) {
    const day = addDays(monday, index)
    const cover = coverOn(state, slot, day)
    const scheduled = scheduledOn(state, slot, day)
    const personId = cover?.personId ?? scheduled
    const coversFor = cover && cover.personId !== scheduled ? scheduled : null
    const last = segments.at(-1)
    if (last && last.personId === personId && last.coversFor === coversFor) last.to = day
    else segments.push({ from: day, to: day, personId, coversFor })
  }
  return segments
}

export const weekOf = (state: OnCallState, monday: Day): Week => ({
  monday,
  slots: {
    onCall: segmentsOf(state, 'onCall', monday),
    backup: segmentsOf(state, 'backup', monday),
    releases: segmentsOf(state, 'releases', monday),
  },
})

export const weeksFrom = (state: OnCallState, day: Day, count: number): Week[] =>
  Array.from({ length: count }, (_, index) => weekOf(state, addDays(mondayOf(day), index * 7)))

/** The first full week after this one that a person has in a slot, to offer it in exchange. */
export function nextFullWeek(state: OnCallState, slot: Slot, personId: string, after: Day): Day | null {
  for (let index = 1; index <= MAX_WEEKS_AHEAD; index += 1) {
    const monday = addDays(mondayOf(after), index * 7)
    const segments = segmentsOf(state, slot, monday)
    if (segments.length === 1 && segments[0]?.personId === personId) return monday
  }
  return null
}

/** Who is there now, and when that person hands over. */
export function current(
  state: OnCallState,
  slot: Slot,
  now: number,
): { personId: string | null; until: number; nextId: string | null } {
  const today = shiftDay(now)
  const personId = personOn(state, slot, today)
  let day = addDays(today, 1)
  while (personOn(state, slot, day) === personId && daysBetween(today, day) < MAX_WEEKS_AHEAD * 7) day = addDays(day, 1)
  return { personId, until: startOf(day), nextId: personOn(state, slot, day) }
}

export const personById = (state: OnCallState, id: string | null): Person | null =>
  state.people.find((person) => person.id === id) ?? null
export const nameOf = (state: OnCallState, id: string | null) => personById(state, id)?.name ?? 'Nobody'
