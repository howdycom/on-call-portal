import {
  addDays,
  daysBetween,
  isDay,
  MAX_WEEKS_AHEAD,
  mondayOf,
  nameOf,
  nextFullWeek,
  personById,
  personOn,
  rangeLabel,
  segmentsOf,
  SLOT_LABEL,
} from './schedule.ts'
import { isZone } from '../zone.ts'
import type { Cover, Day, OnCallState, Person, Slot } from './types.ts'

/** A change the rules do not allow. Its message is written for the person who asked for it. */
export class RuleError extends Error {}

const HISTORY = 200
const NOTE_LENGTH = 140
const NAME_LENGTH = 60

const record = (state: OnCallState, actor: Person, now: number, text: string, over: Partial<OnCallState>): OnCallState => ({
  ...state,
  ...over,
  version: state.version + 1,
  changes: [{ at: new Date(now).toISOString(), by: actor.name, text }, ...state.changes].slice(0, HISTORY),
})

const requireLead = (actor: Person) => {
  if (!actor.lead) throw new RuleError('Only a lead can change the rotation or the team.')
}

const daysIn = (from: Day, to: Day) => Array.from({ length: daysBetween(from, to) + 1 }, (_, index) => addDays(from, index))

export interface CoverRequest {
  slot: Slot
  from: Day
  to: Day
  personId: string
  swap: boolean
  note: string
}

/** Anyone in the team can hand days to somebody else, or exchange two weeks. */
export function addCover(state: OnCallState, request: CoverRequest, actor: Person, today: Day, now: number): OnCallState {
  const { slot, from, to, personId, swap } = request
  const person = personById(state, personId)
  if (!person) throw new RuleError('Choose who takes it.')
  if (!isDay(from) || !isDay(to)) throw new RuleError('Choose the first and the last day.')
  if (to < from) throw new RuleError('The last day is before the first one.')
  if (from < today) throw new RuleError('Days that already passed cannot be changed.')
  if (daysBetween(today, to) > MAX_WEEKS_AHEAD * 7) throw new RuleError('That is too far ahead.')
  const days = daysIn(from, to)
  if (days.every((day) => personOn(state, slot, day) === personId)) throw new RuleError(`${person.name} already has those days.`)
  if (slot === 'backup' && days.some((day) => personOn(state, 'onCall', day) === personId)) {
    throw new RuleError(`${person.name} is on call those days, so somebody else has to be the backup.`)
  }
  const note = request.note.trim().slice(0, NOTE_LENGTH)
  const original = personOn(state, slot, from)
  const cover: Cover = { id: crypto.randomUUID(), slot, from, to, personId, note }
  const label = SLOT_LABEL[slot].toLowerCase()
  if (!swap) {
    const text = `${person.name} takes ${label} from ${nameOf(state, original)}, ${rangeLabel(from, to)}`
    return record(state, actor, now, note ? `${text}. ${note}` : text, { covers: [...state.covers, cover] })
  }
  const whole = from === mondayOf(from) && to === addDays(from, 6) && segmentsOf(state, slot, from).length === 1
  const back = whole ? nextFullWeek(state, slot, personId, from) : null
  if (!original || !back) throw new RuleError('Only whole weeks that each person has complete can be swapped.')
  const exchange: Cover = { id: crypto.randomUUID(), slot, from: back, to: addDays(back, 6), personId: original, note }
  const text = `${person.name} and ${nameOf(state, original)} swap ${label}: ${rangeLabel(from, to)} for ${rangeLabel(exchange.from, exchange.to)}`
  return record(state, actor, now, note ? `${text}. ${note}` : text, { covers: [...state.covers, cover, exchange] })
}

export function removeCover(state: OnCallState, id: string, actor: Person, today: Day, now: number): OnCallState {
  const cover = state.covers.find((item) => item.id === id)
  if (!cover) throw new RuleError('That change is not there any more.')
  if (cover.to < today) throw new RuleError('Days that already passed cannot be changed.')
  const rest = state.covers.filter((item) => item.id !== id)
  const covers = cover.from < today ? [...rest, { ...cover, to: addDays(today, -1) }] : rest
  const text = `Undid: ${nameOf(state, cover.personId)} in ${SLOT_LABEL[cover.slot].toLowerCase()}, ${rangeLabel(cover.from, cover.to)}`
  return record(state, actor, now, text, { covers })
}

export interface RotationRequest {
  from: Day
  onCall: string[]
  releases: string[]
}

export function saveRotation(state: OnCallState, request: RotationRequest, actor: Person, today: Day, now: number): OnCallState {
  requireLead(actor)
  const { from, onCall, releases } = request
  if (!isDay(from) || from !== mondayOf(from)) throw new RuleError('A rotation starts on a Monday.')
  if (from < mondayOf(today)) throw new RuleError('A rotation cannot start in the past.')
  if (daysBetween(today, from) > MAX_WEEKS_AHEAD * 7) throw new RuleError('That is too far ahead.')
  if (onCall.length < 2) throw new RuleError('On call needs at least two people, so there is always a backup.')
  if (releases.length < 1) throw new RuleError('Releases need at least one person.')
  for (const line of [onCall, releases]) {
    if (new Set(line).size !== line.length) throw new RuleError('The same person is twice in a list.')
    if (line.some((id) => !personById(state, id))) throw new RuleError('One of those people is not in the team any more.')
  }
  const names = (line: string[]) => line.map((id) => nameOf(state, id)).join(', ')
  return record(
    state,
    actor,
    now,
    `Rotation from ${rangeLabel(from, from)}. On call: ${names(onCall)}. Releases: ${names(releases)}`,
    {
      confirmed: true,
      rotations: [...state.rotations.filter((rotation) => rotation.from < from), { from, onCall, releases }],
    },
  )
}

export interface PersonRequest {
  id: string | null
  name: string
  slackId: string
  email: string
  lead: boolean
}

export function savePerson(state: OnCallState, request: PersonRequest, actor: Person, now: number): OnCallState {
  requireLead(actor)
  const name = request.name.trim().replace(/\s+/g, ' ')
  const slackId = request.slackId.trim().toUpperCase()
  const email = request.email.trim().toLowerCase()
  if (!name || name.length > NAME_LENGTH) throw new RuleError('Write a name of up to 60 characters.')
  if (slackId && !/^[UW][A-Z0-9]{6,14}$/.test(slackId)) throw new RuleError('A Slack member ID looks like U0123ABCDEF.')
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new RuleError('That is not an email address.')
  const others = state.people.filter((person) => person.id !== request.id)
  if (request.id && others.length === state.people.length) throw new RuleError('That person is not in the team any more.')
  if (others.some((person) => person.name.toLowerCase() === name.toLowerCase()))
    throw new RuleError(`${name} is already in the team.`)
  if (email && others.some((person) => person.email === email)) {
    throw new RuleError('Somebody else in the team has that email.')
  }
  if (!request.lead && !others.some((person) => person.lead)) throw new RuleError('The team needs at least one lead.')
  const person: Person = {
    id: request.id ?? crypto.randomUUID(),
    name,
    slackId: slackId || null,
    email: email || null,
    lead: request.lead,
  }
  const people = request.id ? state.people.map((item) => (item.id === request.id ? person : item)) : [...state.people, person]
  return record(state, actor, now, request.id ? `Edited ${name}` : `Added ${name} to the team`, { people })
}

export function removePerson(state: OnCallState, id: string, actor: Person, today: Day, now: number): OnCallState {
  requireLead(actor)
  const person = personById(state, id)
  if (!person) throw new RuleError('That person is not in the team any more.')
  const first = state.rotations.findLastIndex((rotation) => rotation.from <= today)
  const inUse =
    state.rotations.slice(Math.max(0, first)).some((rotation) => [...rotation.onCall, ...rotation.releases].includes(id)) ||
    state.covers.some((cover) => cover.personId === id && cover.to >= today)
  if (inUse) throw new RuleError(`${person.name} still has turns. Take them out of the rotation first.`)
  if (person.lead && !state.people.some((item) => item.id !== id && item.lead))
    throw new RuleError('The team needs at least one lead.')
  return record(state, actor, now, `Took ${person.name} out of the team`, {
    people: state.people.filter((item) => item.id !== id),
    phones: phonesWithout(state, id),
  })
}

const phonesWithout = (state: OnCallState, id: string) =>
  Object.fromEntries(Object.entries(state.phones).filter(([owner]) => owner !== id))

/** Everybody looks after their own phone, and a lead can do it for the rest. */
function phoneOwner(state: OnCallState, id: string, actor: Person): Person {
  if (id !== actor.id && !actor.lead) throw new RuleError('Only a lead can change the phone of somebody else.')
  const person = personById(state, id)
  if (!person) throw new RuleError('That person is not in the team any more.')
  return person
}

const whosePhone = (person: Person, actor: Person) => (person.id === actor.id ? 'their own phone' : `the phone of ${person.name}`)

export interface PhoneRequest {
  personId: string
  /** Empty to keep the one that is saved. */
  number: string
  timeZone: string
}

/** The history says that a phone changed, never which one it is. */
export function savePhone(state: OnCallState, request: PhoneRequest, actor: Person, now: number): OnCallState {
  const person = phoneOwner(state, request.personId, actor)
  const number = request.number.replace(/[\s().-]/g, '') || state.phones[person.id]?.number
  if (!number || !/^\+[1-9]\d{7,14}$/.test(number)) {
    throw new RuleError('Write the whole number, with + and the country code, such as +1 555 010 0100.')
  }
  if (!isZone(request.timeZone)) throw new RuleError('Choose a time zone.')
  const phones = { ...state.phones, [person.id]: { number, timeZone: request.timeZone } }
  return record(state, actor, now, `Saved ${whosePhone(person, actor)}`, { phones })
}

export function removePhone(state: OnCallState, id: string, actor: Person, now: number): OnCallState {
  const person = phoneOwner(state, id, actor)
  if (!state.phones[id]) throw new RuleError(`${person.name} has no phone here.`)
  return record(state, actor, now, `Removed ${whosePhone(person, actor)}`, { phones: phonesWithout(state, id) })
}
