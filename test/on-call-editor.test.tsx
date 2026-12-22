// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test, vi } from 'vitest'
import {
  coverAction,
  personAction,
  removePersonAction,
  rotationAction,
  undoCoverAction,
  type ActionResult,
} from '../src/app/on-call/actions.ts'
import { RotationEditor, ScheduleTable, TeamList, type RotationProps, type ScheduleProps } from '../src/components/on-call-editor.tsx'
import { weeksFrom } from '../src/lib/on-call/schedule.ts'
import type { Cover, OnCallState } from '../src/lib/on-call/types.ts'
import { team } from './support/fixtures.ts'

vi.mock('../src/app/on-call/actions.ts', () => ({
  coverAction: vi.fn(),
  personAction: vi.fn(),
  removePersonAction: vi.fn(),
  rotationAction: vi.fn(),
  undoCoverAction: vi.fn(),
}))
const actions = [coverAction, personAction, removePersonAction, rotationAction, undoCoverAction].map((action) => vi.mocked(action))
const SAVED: ActionResult = { error: null, done: 1 }

beforeEach(() => {
  // jsdom has no dialogs: these two do what the browser does.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
    fireEvent(this, new Event('close'))
  }
  for (const action of actions) action.mockReset().mockResolvedValue(SAVED)
})
afterEach(cleanup)

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const click = (name: string | RegExp) => userEvent.click(button(name))
const dialog = () => screen.queryByRole('dialog')
const closed = () => waitFor(() => assert.ok(!dialog()))
/** What a form sent, with every field that has more than one value as a list. */
const sent = (action: (typeof actions)[number] | undefined) => {
  const data = action?.mock.calls.at(-1)?.[1] ?? new FormData()
  return Object.fromEntries([...new Set(data.keys())].map((key) => [key, data.getAll(key).join()]))
}

const TODAY = '2026-12-22'
const cover = (over: Partial<Cover> = {}): Cover => ({
  id: 'c1',
  slot: 'onCall',
  from: '2026-12-24',
  to: '2026-12-25',
  personId: 'caro',
  note: '',
  ...over,
})
const table = (state: OnCallState, over: Partial<ScheduleProps> = {}) =>
  render(
    <ScheduleTable
      weeks={weeksFrom(state, TODAY, 2)}
      people={state.people}
      covers={state.covers}
      exchanges={{ 'onCall 2026-12-28': { caro: '2027-01-04' } }}
      today={TODAY}
      me="ana"
      version={state.version}
      hours="Each day starts at 09:00."
      {...over}
    />,
  )

test('the table marks this week and the turns of who is looking', () => {
  table(team({ covers: [cover()] }))
  const [, now, next] = screen.getAllByRole('row')
  assert.match(now?.textContent ?? '', /^21 – 27 DecThis week/)
  assert.match(now?.textContent ?? '', /Ana PazYou21 – 23 DecCaro Sosa24 – 25 DecAna PazYou26 – 27 Dec/)
  assert.doesNotMatch(next?.textContent ?? '', /This week/)
})

test('who is not in the team only reads the table, also a week that nobody has', () => {
  const nobody = team({ rotations: [{ from: '2026-12-28', onCall: ['ana', 'beto'], releases: ['ana'] }] })
  table({ ...nobody, covers: [cover({ from: '2026-12-22', to: '2026-12-22' }), cover({ from: '2026-12-28', to: '2027-01-03' })] }, { me: null })
  assert.ok(!screen.queryByRole('button'))
  const [, now, next] = screen.getAllByRole('row')
  assert.match(now?.textContent ?? '', /NobodyMon 21 DecCaro SosaTue 22 DecNobody23 – 27 Dec/)
  assert.match(next?.textContent ?? '', /Caro Sosafor Ana Paz/)
})

test('a whole week can be handed over or swapped', async () => {
  table(team())
  await click('Change on call, 28 Dec – 3 Jan: Beto Ruiz')
  const box = within(dialog() as HTMLElement)
  assert.deepEqual(
    box.getAllByRole('option').map((option) => option.textContent),
    ['Choose a person', 'Ana Paz', 'Caro Sosa'],
  )
  assert.ok(!box.queryByRole('checkbox'))
  await userEvent.selectOptions(box.getByRole('combobox'), 'caro')
  await userEvent.click(box.getByRole('checkbox', { name: 'Swap: Beto Ruiz takes Caro Sosa’s week of Mon 4 Jan' }))
  await userEvent.type(box.getByLabelText('Note, optional'), 'A trip')
  await click('Save')
  assert.deepEqual(sent(vi.mocked(coverAction)), {
    version: '3',
    slot: 'onCall',
    person: 'caro',
    from: '2026-12-28',
    to: '2027-01-03',
    swap: 'on',
    note: 'A trip',
  })
  await closed()
})

test('only some days are handed over, without a swap, and what is refused keeps what was typed', async () => {
  let answer: (result: ActionResult) => void = () => {}
  vi.mocked(coverAction).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  table(team())
  await click('Change on call, 28 Dec – 3 Jan: Beto Ruiz')
  await userEvent.selectOptions(screen.getByRole('combobox'), 'caro')
  fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-12-29' } })
  fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-12-30' } })
  assert.ok(!screen.queryByRole('checkbox'))
  await click('Save')
  assert.equal(button('Saving').disabled, true)
  await act(async () => answer({ error: 'Caro is away', done: 0 }))
  assert.equal(screen.getAllByRole('alert')[0]?.textContent, 'Caro is away')
  assert.equal(screen.getByLabelText<HTMLInputElement>('First day').value, '2026-12-29')
  await click('Cancel')
  await closed()
})

test('this week starts today, and its changes can be undone', async () => {
  const past = cover({ id: 'old', from: '2026-12-21', to: '2026-12-21' })
  table(team({ covers: [past, cover()] }))
  await click(/^Change on call, 21 – 27 Dec/)
  const box = within(dialog() as HTMLElement)
  assert.equal(box.getByLabelText<HTMLInputElement>('First day').value, TODAY)
  assert.match(dialog()?.textContent ?? '', /24 – 25 Dec: Caro Sosa, covering for Ana Paz/)
  assert.equal(box.getAllByRole('listitem').length, 1)
  await click('Undo')
  assert.deepEqual(sent(vi.mocked(undoCoverAction)), { version: '3', cover: 'c1' })
  await closed()
})

test('a week without anybody can be taken, and a click outside closes the dialog', async () => {
  table(team({ rotations: [] }))
  await click('Change releases, 28 Dec – 3 Jan: Nobody')
  assert.equal(within(dialog() as HTMLElement).getAllByRole('option').length, 4)
  await userEvent.click(screen.getByRole('heading', { level: 2 }))
  assert.ok(dialog())
  fireEvent.click(dialog() as HTMLElement)
  await closed()
})

const start = (monday: string, onCall = ['ana', 'beto'], releases = ['caro']) => ({ monday, label: `Week of ${monday}`, onCall, releases })
const rotation = (over: Partial<RotationProps> = {}) =>
  render(
    <RotationEditor
      people={team().people}
      version={3}
      starts={[start('2026-12-21'), start('2026-12-28', ['beto', 'caro', 'ana'], ['ana'])]}
      confirmed
      {...over}
    />,
  )

test('a lead confirms the order as it is', async () => {
  let answer: (result: ActionResult) => void = () => {}
  vi.mocked(rotationAction).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  rotation({ confirmed: false })
  await click('Confirm this order')
  assert.deepEqual(sent(vi.mocked(rotationAction)), { version: '3', from: '2026-12-21', onCall: 'ana,beto', releases: 'caro' })
  assert.equal(button('Saving').disabled, true)
  await act(async () => answer({ error: 'Somebody changed it', done: 0 }))
  assert.equal(screen.getByRole('alert').textContent, 'Somebody changed it')
})

test('the order is edited by moving, taking out and adding people', async () => {
  rotation()
  await click('Edit rotation')
  const lists = screen.getAllByRole('group').map((group) => within(group))
  const [onCall, releases] = lists as [(typeof lists)[number], (typeof lists)[number]]
  const names = () => onCall.getAllByRole('listitem').map((item) => item.textContent?.replace(/[↑↓×]/g, ''))
  assert.deepEqual(names(), ['Beto RuizMon 28 Dec', 'Caro SosaMon 4 Jan', 'Ana PazMon 11 Jan'])
  assert.ok(!onCall.queryByRole('combobox'))
  assert.equal(onCall.getByRole<HTMLButtonElement>('button', { name: 'Move Beto Ruiz up' }).disabled, true)
  assert.equal(onCall.getByRole<HTMLButtonElement>('button', { name: 'Move Ana Paz down' }).disabled, true)
  await userEvent.click(onCall.getByRole('button', { name: 'Move Ana Paz up' }))
  await userEvent.click(onCall.getByRole('button', { name: 'Move Beto Ruiz down' }))
  await userEvent.click(onCall.getByRole('button', { name: 'Take out Caro Sosa' }))
  await userEvent.selectOptions(releases.getByRole('combobox', { name: 'Add a person to releases' }), 'caro')
  await click('Save rotation')
  assert.deepEqual(sent(vi.mocked(rotationAction)), { version: '3', from: '2026-12-28', onCall: 'ana,beto', releases: 'ana,caro' })
  await closed()
})

test('choosing another Monday brings the order it would have there', async () => {
  let answer: (result: ActionResult) => void = () => {}
  vi.mocked(rotationAction).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  rotation()
  await click('Edit rotation')
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Starts' }), '2026-12-21')
  await click('Save rotation')
  assert.deepEqual(sent(vi.mocked(rotationAction)), { version: '3', from: '2026-12-21', onCall: 'ana,beto', releases: 'caro' })
  assert.equal(button('Saving').disabled, true)
  await act(async () => answer({ error: null, done: 0 }))
  await click('Cancel')
  await closed()
})

test('without weeks to start on, the form opens empty', async () => {
  rotation({ starts: [], confirmed: false })
  assert.ok(!screen.queryByRole('button', { name: 'Confirm this order' }))
  await click('Edit rotation')
  assert.ok(!within(dialog() as HTMLElement).queryByRole('listitem'))
})

test('a lead adds a person, changes one and takes one out', async () => {
  const { container } = render(<TeamList people={team().people} version={3} canEdit />)
  assert.match(container.textContent ?? '', /Ana PazLead.*Caro SosaNo Slack ID yet/)
  await click('Add a person')
  assert.ok(!screen.queryByRole('button', { name: /out of the team/ }))
  await userEvent.type(screen.getByLabelText('Name'), 'Dani')
  await userEvent.click(screen.getByRole('checkbox'))
  await click('Save')
  assert.deepEqual(sent(vi.mocked(personAction)), { version: '3', id: '', name: 'Dani', email: '', slackId: '', lead: 'on' })
  await closed()

  let answer: (result: ActionResult) => void = () => {}
  vi.mocked(personAction).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
  await click(/^Edit\s*Ana Paz/)
  await click('Save')
  assert.deepEqual(sent(vi.mocked(personAction)), {
    version: '3',
    id: 'ana',
    name: 'Ana Paz',
    email: 'ana@acme.test',
    slackId: 'UANA00001',
    lead: 'on',
  })
  assert.equal(button('Saving').disabled, true)
  await act(async () => answer({ error: null, done: 0 }))

  vi.mocked(removePersonAction).mockResolvedValue({ error: 'Ana still has turns', done: 0 })
  await click('Take Ana Paz out of the team')
  assert.deepEqual(sent(vi.mocked(removePersonAction)), { version: '3', id: 'ana' })
  await waitFor(() => assert.equal(within(dialog() as HTMLElement).getByRole('alert').textContent, 'Ana still has turns'))
  await click('Cancel')
  await closed()
})

test('who is not a lead sees the team without buttons', () => {
  render(<TeamList people={team().people} version={3} canEdit={false} />)
  assert.ok(!screen.queryByRole('button'))
})
