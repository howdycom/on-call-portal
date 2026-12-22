import assert from 'node:assert/strict'
import { revalidatePath } from 'next/cache'
import { beforeEach, test, vi } from 'vitest'
import { refreshPage } from '../src/app/actions.ts'
import {
  coverAction,
  personAction,
  removePersonAction,
  rotationAction,
  undoCoverAction,
  type ActionResult,
} from '../src/app/on-call/actions.ts'
import { refreshScope } from '../src/lib/data.ts'
import { whoAmI } from '../src/lib/on-call/session.ts'
import { changeOnCall, readOnCall } from '../src/lib/on-call/store.ts'
import type { OnCallState } from '../src/lib/on-call/types.ts'
import { NOW, team } from './support/fixtures.ts'

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('../src/lib/on-call/session.ts', () => ({ whoAmI: vi.fn() }))
vi.mock('../src/lib/on-call/store.ts', () => ({ readOnCall: vi.fn(), changeOnCall: vi.fn() }))
vi.mock('../src/lib/data.ts', async (original) => ({
  ...(await original<typeof import('../src/lib/data.ts')>()),
  refreshScope: vi.fn(),
}))

let saved: OnCallState
/** The schedule that is saved, and who is asking. */
function given(state: OnCallState, who: string | null) {
  saved = state
  vi.mocked(whoAmI).mockResolvedValue({ email: null, person: team().people.find(({ id }) => id === who) ?? null })
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.mocked(revalidatePath).mockClear()
  vi.mocked(changeOnCall).mockClear()
  vi.mocked(readOnCall).mockImplementation(async () => saved)
  vi.mocked(changeOnCall).mockImplementation(async (_version, change) => (saved = change(saved)))
  given(team(), 'ana')
})

const form = (fields: Record<string, string | string[] | Blob>) => {
  const data = new FormData()
  for (const [name, value] of Object.entries(fields)) for (const item of [value].flat()) data.append(name, item)
  return data
}
type Action = (state: ActionResult, data: FormData) => Promise<ActionResult>
const ask = (action: Action, fields: Parameters<typeof form>[0]) =>
  action({ error: null, done: 0 }, form({ version: '3', ...fields }))
const DONE = { error: null, done: NOW }

test('refreshing reads again only what the page shows, and refuses a page it does not know', async () => {
  await refreshPage(form({ scope: 'health' }))
  assert.deepEqual(vi.mocked(refreshScope).mock.calls, [['health']])
  assert.equal(vi.mocked(revalidatePath).mock.calls.length, 1)
  await assert.rejects(refreshPage(form({ scope: 'other' })), /Unknown page/)
})

test('a turn is handed over and taken back', async () => {
  given(team(), 'beto')
  const cover = { slot: 'onCall', from: '2026-12-24', to: '2026-12-25', person: 'caro', note: 'A trip' }
  assert.deepEqual(await ask(coverAction, cover), DONE)
  assert.deepEqual([saved.covers.length, saved.changes[0]?.by], [1, 'Beto Ruiz'])
  assert.equal(vi.mocked(changeOnCall).mock.calls[0]?.[0], 3)
  assert.equal(vi.mocked(revalidatePath).mock.calls.length, 1)
  assert.deepEqual(await ask(undoCoverAction, { cover: saved.covers[0]?.id ?? '' }), DONE)
  assert.equal(saved.covers.length, 0)
})

test('a swap has to be asked for', async () => {
  const week = { slot: 'onCall', from: '2026-12-28', to: '2027-01-03', person: 'caro' }
  await ask(coverAction, { ...week, swap: 'on' })
  assert.equal(saved.covers.length, 2)
  given(team(), 'ana')
  await ask(coverAction, week)
  assert.equal(saved.covers.length, 1)
})

test('a lead saves the rotation and the team', async () => {
  assert.deepEqual(await ask(rotationAction, { from: '2026-12-28', onCall: ['beto', 'ana'], releases: ['ana'] }), DONE)
  assert.deepEqual(saved.rotations.at(-1)?.onCall, ['beto', 'ana'])
  assert.deepEqual(await ask(personAction, { id: '', name: 'Dani', slackId: '', email: '', lead: 'on' }), DONE)
  const added = saved.people.at(-1)
  assert.deepEqual([added?.name, added?.lead], ['Dani', true])
  assert.deepEqual(await ask(personAction, { id: 'beto', name: 'Beto R.' }), DONE)
  assert.equal(saved.people[1]?.name, 'Beto R.')
  assert.deepEqual(await ask(removePersonAction, { id: added?.id ?? '' }), DONE)
  assert.equal(saved.people.length, 3)
})

test('who is asking comes from the session, and has to be in the team also when it is saved', async () => {
  const outsider = /You are not in the on-call team/
  given(team(), null)
  assert.match((await ask(undoCoverAction, { cover: 'x' })).error ?? '', outsider)
  assert.equal(vi.mocked(changeOnCall).mock.calls.length, 0)
  given(team({ people: team().people.slice(1) }), 'ana')
  assert.match((await ask(undoCoverAction, { cover: 'x' })).error ?? '', outsider)
  given(team(), 'beto')
  assert.match((await ask(rotationAction, { from: '2026-12-28' })).error ?? '', /Only a lead/)
  assert.equal(vi.mocked(revalidatePath).mock.calls.length, 0)
})

test('what makes no sense is refused with its reason, and a failure is told without its details', async () => {
  assert.deepEqual(await ask(coverAction, { slot: new Blob(['onCall']) }), { error: 'Choose what to hand over.', done: 0 })
  assert.match((await ask(coverAction, { slot: 'onCall', person: 'nobody' })).error ?? '', /Choose who takes it/)
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.mocked(changeOnCall).mockRejectedValue(new Error('the disk is full'))
  assert.deepEqual(await ask(undoCoverAction, { cover: 'x' }), {
    error: 'The change could not be saved. Try again.',
    done: 0,
  })
  assert.equal(log.mock.calls.length, 1)
})
