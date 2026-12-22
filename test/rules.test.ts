import assert from 'node:assert/strict'
import { test } from 'vitest'
import { addCover, removeCover, removePerson, RuleError, savePerson, saveRotation } from '../src/lib/on-call/changes.ts'
import { nameOf, nextFullWeek, personOn } from '../src/lib/on-call/schedule.ts'
import type { Cover, OnCallState, Person } from '../src/lib/on-call/types.ts'
import { NOW, team } from './support/fixtures.ts'

const TODAY = '2026-12-22'
const [ANA, BETO] = team().people as [Person, Person, Person]

const refused = (change: () => unknown, message: RegExp) =>
  assert.throws(change, (error) => error instanceof RuleError && message.test(error.message))

const cover = (over: Partial<Cover> = {}): Cover => ({
  id: 'c1',
  slot: 'onCall',
  from: '2026-12-24',
  to: '2026-12-25',
  personId: 'caro',
  note: '',
  ...over,
})
const handOver = (state: OnCallState, over: object) =>
  addCover(state, { ...cover(), swap: false, ...over }, BETO, TODAY, NOW)

test('handing days over is refused when it makes no sense', () => {
  const cases: [object, RegExp][] = [
    [{ personId: 'nobody' }, /Choose who takes it/],
    [{ from: 'soon' }, /Choose the first and the last day/],
    [{ to: '2026-02-30' }, /Choose the first and the last day/],
    [{ to: '2026-12-23' }, /The last day is before the first one/],
    [{ from: '2026-12-20' }, /already passed/],
    [{ to: '2027-12-20' }, /too far ahead/],
    [{ personId: 'ana' }, /Ana Paz already has those days/],
    [{ slot: 'backup', personId: 'ana' }, /is on call those days/],
    [{ swap: true }, /Only whole weeks/],
  ]
  for (const [over, message] of cases) refused(() => handOver(team(), over), message)
  const alone = team({ rotations: [{ from: '2026-12-21', onCall: ['ana', 'beto'], releases: ['ana'] }] })
  refused(() => handOver(alone, { swap: true, from: '2026-12-28', to: '2027-01-03', personId: 'caro' }), /Only whole weeks/)
})

test('a note goes with the change in the history', () => {
  const state = handOver(team(), { note: '  A trip  ' })
  assert.equal(state.changes[0]?.text, 'Caro Sosa takes on call from Ana Paz, 24 – 25 Dec. A trip')
  assert.equal(handOver(team(), {}).changes[0]?.text, 'Caro Sosa takes on call from Ana Paz, 24 – 25 Dec')
  const week = { swap: true, from: '2026-12-28', to: '2027-01-03', personId: 'caro' }
  const swapped = handOver(team(), { ...week, note: 'A trip' })
  assert.deepEqual([swapped.covers.length, swapped.changes[0]?.text.endsWith('. A trip')], [2, true])
  assert.equal(handOver(team(), week).changes[0]?.text.endsWith('17 Jan'), false)
})

test('only what is still there and has not passed can be undone', () => {
  refused(() => removeCover(team(), 'gone', BETO, TODAY, NOW), /not there any more/)
  const past = team({ covers: [cover({ from: '2026-12-10', to: '2026-12-11' })] })
  refused(() => removeCover(past, 'c1', BETO, TODAY, NOW), /already passed/)
  assert.deepEqual(removeCover(team({ covers: [cover()] }), 'c1', BETO, TODAY, NOW).covers, [])
})

test('a rotation needs a Monday that is close, and people of the team who are there once', () => {
  const save = (over: object) =>
    saveRotation(team(), { from: '2026-12-28', onCall: ['ana', 'beto'], releases: ['ana'], ...over }, ANA, TODAY, NOW)
  const cases: [object, RegExp][] = [
    [{ from: 'soon' }, /starts on a Monday/],
    [{ from: '2026-12-29' }, /starts on a Monday/],
    [{ from: '2026-12-14' }, /cannot start in the past/],
    [{ from: '2027-12-20' }, /too far ahead/],
    [{ onCall: ['ana'] }, /at least two people/],
    [{ releases: [] }, /at least one person/],
    [{ onCall: ['ana', 'ana'] }, /twice in a list/],
    [{ releases: ['gone'] }, /not in the team any more/],
  ]
  for (const [over, message] of cases) refused(() => save(over), message)
  assert.equal(save({}).confirmed, true)
})

test('a person needs a name, an address and a Slack ID that can be right, and that nobody else has', () => {
  const save = (over: object) =>
    savePerson(team(), { id: 'beto', name: 'Beto', slackId: '', email: '', lead: false, ...over }, ANA, NOW)
  const cases: [object, RegExp][] = [
    [{ name: '  ' }, /up to 60 characters/],
    [{ name: 'a'.repeat(61) }, /up to 60 characters/],
    [{ slackId: 'beto' }, /looks like U0123ABCDEF/],
    [{ email: 'beto' }, /not an email address/],
    [{ id: 'gone' }, /not in the team any more/],
    [{ name: 'ana  paz' }, /ana paz is already in the team/],
    [{ email: 'ANA@acme.test' }, /Somebody else in the team has that email/],
    [{ id: 'ana', name: 'Ana', lead: false }, /at least one lead/],
  ]
  for (const [over, message] of cases) refused(() => save(over), message)
  assert.deepEqual(save({}).people[1], { id: 'beto', name: 'Beto', slackId: null, email: null, lead: false })
  const added = save({ id: null, name: 'Dani', slackId: 'u0123abcdef', email: 'Dani@acme.test', lead: true })
  const [last] = added.people.slice(-1)
  assert.deepEqual([last?.slackId, last?.email, added.changes[0]?.text], [
    'U0123ABCDEF',
    'dani@acme.test',
    'Added Dani to the team',
  ])
})

test('a person leaves the team only when no turn is left, and never the last lead', () => {
  const remove = (state: OnCallState, id: string) => removePerson(state, id, ANA, TODAY, NOW)
  refused(() => remove(team(), 'gone'), /not in the team any more/)
  refused(() => remove(team(), 'beto'), /still has turns/)
  const free = team({ rotations: [] })
  refused(() => remove({ ...free, covers: [cover({ personId: 'beto' })] }, 'beto'), /still has turns/)
  refused(() => remove(free, 'ana'), /at least one lead/)
  const old = [cover({ personId: 'beto', from: '2026-12-01', to: '2026-12-02' })]
  assert.deepEqual(
    remove({ ...free, covers: old }, 'beto').people.map(({ id }) => id),
    ['ana', 'caro'],
  )
  refused(() => savePerson(team(), { id: null, name: 'X', slackId: '', email: '', lead: false }, BETO, NOW), /Only a lead/)
})

test('a schedule with one person or without anybody has no backup, and nobody to swap with', () => {
  const alone = team({ rotations: [{ from: '2026-12-21', onCall: ['ana'], releases: [] }] })
  assert.deepEqual([personOn(alone, 'backup', TODAY), personOn(alone, 'releases', TODAY)], [null, null])
  assert.equal(nextFullWeek(alone, 'onCall', 'beto', TODAY), null)
  const split = team({ covers: [cover({ from: '2027-01-12', to: '2027-01-13', personId: 'ana' })] })
  assert.equal(nextFullWeek(split, 'onCall', 'caro', TODAY), '2027-01-04')
  assert.deepEqual([nameOf(alone, null), nameOf(alone, 'ana')], ['Nobody', 'Ana Paz'])
})
