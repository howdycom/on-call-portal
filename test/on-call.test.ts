import assert from 'node:assert/strict'
import { test } from 'vitest'
import { addCover, removeCover, removePerson, RuleError, savePerson, saveRotation } from '../src/lib/on-call/changes.ts'
import {
  current,
  mondayOf,
  nextFullWeek,
  personOn,
  rangeLabel,
  segmentsOf,
  shiftDay,
  startOf,
  weeksFrom,
} from '../src/lib/on-call/schedule.ts'
import { announcement, dueMessages, plainMention, reminders, slackSettings } from '../src/lib/on-call/slack.ts'
import type { OnCallState, Person } from '../src/lib/on-call/types.ts'

const person = (id: string, lead = false): Person => ({
  id,
  name: id.toUpperCase(),
  slackId: `U0000000${id}`,
  email: `${id}@example.com`,
  lead,
})
const LEAD = person('a', true)
const MEMBER = person('b')
const TODAY = '2026-12-22'
const NOW = Date.parse('2026-12-22T14:00:00Z')

const state: OnCallState = {
  version: 1,
  people: [LEAD, MEMBER, person('c'), person('d')],
  rotations: [{ from: '2026-12-21', onCall: ['a', 'b', 'c'], releases: ['c', 'd'] }],
  confirmed: true,
  covers: [],
  changes: [],
  sent: [],
  seen: {},
  found: {},
  phones: {},
  calls: null,
}
const cover = (over: object) => ({
  slot: 'onCall' as const,
  from: '2026-12-24',
  to: '2026-12-25',
  personId: 'c',
  swap: false,
  note: '',
  ...over,
})
const refused = (run: () => unknown, message: RegExp) =>
  assert.throws(run, (error) => error instanceof RuleError && message.test(error.message))

test('a shift day starts at 09:00 in Buenos Aires', () => {
  assert.equal(shiftDay(Date.parse('2026-12-21T11:59:00Z')), '2026-12-20')
  assert.equal(shiftDay(Date.parse('2026-12-21T12:00:00Z')), '2026-12-21')
  assert.equal(startOf('2026-12-21'), Date.parse('2026-12-21T12:00:00Z'))
  assert.equal(mondayOf('2026-12-27'), '2026-12-21')
  assert.equal(rangeLabel('2026-12-28', '2027-01-03'), '28 Dec – 3 Jan')
})

test('turns change every Monday, and the backup is the next person in line', () => {
  const weeks = weeksFrom(state, TODAY, 4)
  assert.deepEqual(
    weeks.map((week) => week.slots.onCall[0]?.personId),
    ['a', 'b', 'c', 'a'],
  )
  assert.deepEqual(
    weeks.map((week) => week.slots.backup[0]?.personId),
    ['b', 'c', 'a', 'b'],
  )
  assert.deepEqual(
    weeks.map((week) => week.slots.releases[0]?.personId),
    ['c', 'd', 'c', 'd'],
  )
  assert.deepEqual(current(state, 'onCall', NOW), { personId: 'a', until: startOf('2026-12-28'), nextId: 'b' })
  assert.equal(personOn({ ...state, rotations: [] }, 'onCall', TODAY), null)
})

test('the backup is somebody free: not on releases, and not who handed the day over', () => {
  const [rotation] = state.rotations
  assert.ok(rotation)
  const team = { ...state, rotations: [{ ...rotation, onCall: ['a', 'b', 'c', 'd'], releases: ['b'] }] }
  assert.equal(personOn(team, 'backup', TODAY), 'c')
  const covered = addCover(team, cover({ personId: 'c' }), MEMBER, TODAY, NOW)
  assert.equal(personOn(covered, 'backup', '2026-12-24'), 'd')
  const two = { ...state, rotations: [{ ...rotation, onCall: ['a', 'b'], releases: ['b'] }] }
  assert.equal(personOn(two, 'backup', TODAY), 'b')
})

test('covering some days splits the week, and nobody is their own backup', () => {
  const next = addCover(state, cover({ personId: 'b' }), MEMBER, TODAY, NOW)
  assert.deepEqual(
    segmentsOf(next, 'onCall', '2026-12-21').map(({ from, to, personId, coversFor }) => [from, to, personId, coversFor]),
    [
      ['2026-12-21', '2026-12-23', 'a', null],
      ['2026-12-24', '2026-12-25', 'b', 'a'],
      ['2026-12-26', '2026-12-27', 'a', null],
    ],
  )
  assert.equal(personOn(next, 'backup', '2026-12-24'), 'c')
  assert.deepEqual([next.version, next.changes[0]?.by], [2, 'B'])
  assert.equal(next.changes[0]?.text, 'B takes on call from A, 24 – 25 Dec')
  const undone = removeCover(next, next.covers[0]?.id ?? '', MEMBER, TODAY, NOW)
  assert.equal(segmentsOf(undone, 'onCall', '2026-12-21').length, 1)
})

test('undoing a cover that already started keeps the days that passed', () => {
  const next = addCover(state, cover({ from: TODAY, to: '2026-12-27' }), LEAD, TODAY, NOW)
  const undone = removeCover(next, next.covers[0]?.id ?? '', LEAD, '2026-12-24', NOW)
  assert.deepEqual([personOn(undone, 'onCall', '2026-12-23'), personOn(undone, 'onCall', '2026-12-24')], ['c', 'a'])
})

test('two people can swap whole weeks', () => {
  assert.equal(nextFullWeek(state, 'onCall', 'c', '2026-12-28'), '2027-01-04')
  const next = addCover(state, cover({ from: '2026-12-28', to: '2027-01-03', swap: true }), MEMBER, TODAY, NOW)
  assert.equal(personOn(next, 'onCall', '2026-12-30'), 'c')
  assert.equal(personOn(next, 'onCall', '2027-01-06'), 'b')
  refused(() => addCover(state, cover({ from: '2026-12-29', to: '2027-01-03', swap: true }), MEMBER, TODAY, NOW), /whole weeks/)
})

test('changes that make no sense are refused', () => {
  refused(() => addCover(state, cover({ from: '2026-12-21' }), LEAD, TODAY, NOW), /already passed/)
  refused(() => addCover(state, cover({ to: '2026-12-23' }), LEAD, TODAY, NOW), /before the first/)
  refused(() => addCover(state, cover({ from: 'x' }), LEAD, TODAY, NOW), /first and the last/)
  refused(() => addCover(state, cover({ personId: 'a' }), LEAD, TODAY, NOW), /already has/)
  refused(() => addCover(state, cover({ personId: 'zz' }), LEAD, TODAY, NOW), /Choose who/)
  refused(() => addCover(state, cover({ slot: 'backup', personId: 'a' }), LEAD, TODAY, NOW), /on call those days/)
  refused(() => addCover(state, cover({ from: '2028-01-03', to: '2028-01-04' }), LEAD, TODAY, NOW), /too far/)
})

test('only a lead can change the rotation, and past weeks stay as they were', () => {
  const request = { from: '2026-12-28', onCall: ['d', 'a'], releases: ['b'] }
  refused(() => saveRotation(state, request, MEMBER, TODAY, NOW), /Only a lead/)
  const next = saveRotation({ ...state, confirmed: false }, request, LEAD, TODAY, NOW)
  assert.deepEqual([personOn(next, 'onCall', '2026-12-23'), personOn(next, 'onCall', '2026-12-28')], ['a', 'd'])
  assert.equal(next.confirmed, true)
  refused(() => saveRotation(state, { ...request, from: '2026-12-29' }, LEAD, TODAY, NOW), /Monday/)
  refused(() => saveRotation(state, { ...request, from: '2026-12-14' }, LEAD, TODAY, NOW), /past/)
  refused(() => saveRotation(state, { ...request, onCall: ['a'] }, LEAD, TODAY, NOW), /two people/)
  refused(() => saveRotation(state, { ...request, onCall: ['a', 'a'] }, LEAD, TODAY, NOW), /twice/)
})

test('the team is edited by leads, and always keeps one', () => {
  const request = { id: null, name: ' New  Person ', slackId: 'u0abc12345', email: ' New.Person@Example.com ', lead: false }
  refused(() => savePerson(state, request, MEMBER, NOW), /Only a lead/)
  const added = savePerson(state, request, LEAD, NOW).people.at(-1)
  assert.deepEqual([added?.name, added?.slackId, added?.email], ['New Person', 'U0ABC12345', 'new.person@example.com'])
  refused(() => savePerson(state, { ...request, email: 'b@example.com' }, LEAD, NOW), /has that email/)
  refused(() => savePerson(state, { ...request, email: 'nobody' }, LEAD, NOW), /not an email/)
  refused(() => savePerson(state, { ...request, slackId: 'nope' }, LEAD, NOW), /Slack member ID/)
  refused(() => savePerson(state, { ...request, id: 'a', name: 'A' }, LEAD, NOW), /at least one lead/)
  refused(() => removePerson(state, 'b', LEAD, TODAY, NOW), /still has turns/)
  const without = saveRotation(state, { from: '2026-12-21', onCall: ['a', 'c'], releases: ['c'] }, LEAD, TODAY, NOW)
  assert.equal(removePerson(without, 'b', LEAD, TODAY, NOW).people.length, 3)
})

test('the weekly message names the three people and the days somebody else covers', () => {
  const covered = addCover(state, cover({}), LEAD, TODAY, NOW)
  const { text, at } = announcement(covered, '2026-12-21', plainMention)
  assert.equal(
    text,
    'Morning team! This week @A is on call, with @B as backup, and @C runs the releases.\n@C is on call from Thu 24 Dec to Fri 25 Dec.',
  )
  assert.equal(at, Date.parse('2026-12-21T12:00:00Z'))
  const [first] = reminders(state, '2026-12-28', plainMention)
  assert.equal(
    first?.text,
    'Hi! You are on call from Mon 28 Dec, 09:00 to Mon 4 Jan, 09:00, Buenos Aires time. Your backup is @C. If you cannot, hand it over in the on-call portal.',
  )
  assert.equal(first?.at, Date.parse('2026-12-24T13:00:00Z'))
})

test('a message goes out once, on time, and only for a confirmed order', () => {
  const monday = Date.parse('2026-12-28T12:01:00Z')
  assert.deepEqual(
    dueMessages(state, monday).map((message) => message.key),
    ['week-2026-12-28'],
  )
  assert.match(dueMessages(state, monday)[0]?.text ?? '', /<@U0000000b> is on call/)
  assert.equal(dueMessages({ ...state, sent: ['week-2026-12-28'] }, monday).length, 0)
  assert.equal(dueMessages({ ...state, confirmed: false }, monday).length, 0)
  assert.equal(dueMessages(state, Date.parse('2026-12-28T19:00:00Z')).length, 0)
  assert.equal(dueMessages(state, Date.parse('2026-12-24T13:05:00Z')).length, 2)
  assert.equal(slackSettings({}), null)
  assert.equal(slackSettings({ ON_CALL_SLACK_TOKEN: 'x' }), null)
})
