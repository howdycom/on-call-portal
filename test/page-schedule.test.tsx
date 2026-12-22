// @vitest-environment jsdom
import { getAllByRole, getByRole, getByText, queryByRole, queryByText } from '@testing-library/dom'
import assert from 'node:assert/strict'
import { beforeEach, test, vi } from 'vitest'
import SchedulePage from '../src/app/on-call/schedule/page.tsx'
import { notifyProblem } from '../src/lib/on-call/notify.ts'
import { ago, team } from './support/fixtures.ts'
import { portalKnows, serve, under, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')
vi.mock('../src/lib/on-call/notify.ts', async (original) => ({
  ...(await original<typeof import('../src/lib/on-call/notify.ts')>()),
  notifyProblem: vi.fn(),
}))

beforeEach(() => void vi.mocked(notifyProblem).mockReturnValue(null))

test('a lead sees eight weeks, and can change the turns, the rotation and the team', async () => {
  const change = { at: ago(5), by: 'Ana Paz', text: 'Added Caro Sosa to the team' }
  portalKnows({ email: 'ana@acme.test', state: team({ changes: [change] }) })
  const page = await serve(<SchedulePage />)
  const turns = under(page, 'Turns')
  assert.match(wordsOf(turns), /Choose a turn to hand it over or swap it/)
  assert.equal(getAllByRole(turns, 'row').length, 9)
  assert.ok(getByRole(turns, 'button', { name: 'Change on call, 21 – 27 Dec: Ana Paz' }))
  assert.ok(getByRole(turns, 'button', { name: 'Edit rotation' }))
  assert.ok(!queryByRole(turns, 'button', { name: 'Confirm this order' }))
  assert.match(wordsOf(under(page, 'Behind the schedule')), /3 people, 1 without a Slack ID/)
  assert.ok(getByText(page, 'Add a person'))
  assert.match(wordsOf(page), /Last change 5 h ago.*Added Caro Sosa to the teamAna Paz, 5 h ago/)
})

test('an order that is only a suggestion asks a lead to confirm it', async () => {
  portalKnows({ email: 'ana@acme.test', state: team({ confirmed: false }) })
  const page = await serve(<SchedulePage />)
  assert.ok(getByRole(page, 'button', { name: 'Confirm this order' }))
  assert.match(wordsOf(under(page, 'Turns')), /A lead has to confirm this order/)
  assert.ok(getByText(page, 'Direct messages start when Slack is connected and a lead confirms the order'))
})

test('who is not a lead or not in the team sees what they can do', async () => {
  portalKnows()
  const member = await serve(<SchedulePage />)
  assert.ok(!queryByRole(member, 'button', { name: 'Edit rotation' }))
  assert.ok(!queryByText(member, 'Add a person'))
  portalKnows({ email: 'new@acme.test' })
  const stranger = await serve(<SchedulePage />)
  assert.match(wordsOf(stranger), /new@acme\.test is not in the on-call team, so you can look but not change it\./)
  assert.ok(!queryByRole(stranger, 'button', { name: /^Change/ }))
  portalKnows({ email: null })
  assert.match(wordsOf(await serve(<SchedulePage />)), /The portal could not tell who you are/)
})

test('without a rotation or people, it says what is missing', async () => {
  portalKnows({ state: team({ people: [], rotations: [] }) })
  const page = await serve(<SchedulePage />)
  assert.match(wordsOf(under(page, 'Turns')), /There is no rotation yet/)
  assert.match(wordsOf(page), /0 people/)
  assert.match(wordsOf(page), /No changes yetEvery change to the schedule will be listed here\./)
})

test('the page says whether the direct messages are going out', async () => {
  const badge = async () => wordsOf(getByText(await serve(<SchedulePage />), 'Slack messages').closest('summary'))
  portalKnows()
  assert.match(await badge(), /WaitingDirect messages start when Slack is connected$/)
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
  assert.match(await badge(), /OnWho is on call gets a direct message for each new message$/)
  vi.stubEnv('ON_CALL_SLACK_DM_FINDINGS', 'on')
  assert.match(await badge(), /for each new message, and for each problem the portal finds$/)
  vi.mocked(notifyProblem).mockReturnValue('Slack refused the token.')
  assert.match(await badge(), /FailingSlack refused the token\.$/)
  vi.stubEnv('ON_CALL_SLACK_DM', 'off')
  assert.match(await badge(), /OffDirect messages were turned off$/)
})

test('the messages of the next week can be read before they go out', async () => {
  portalKnows()
  const off = wordsOf(await serve(<SchedulePage />))
  assert.match(off, /To Ana PazWhen something new arrives, for example2 new messages in the on-call channels/)
  assert.match(off, /To Beto RuizThu 24 Dec, 10:00 \(off\)/)
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
  vi.stubEnv('ON_CALL_SLACK_CHANNEL', '#dev')
  const on = wordsOf(await serve(<SchedulePage />))
  assert.match(on, /In #\S+Mon 28 Dec, 09:\d\dMorning team!/)
})
