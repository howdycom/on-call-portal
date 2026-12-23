// @vitest-environment jsdom
import { asRequest, AUDIENCE, signedIn, signInKeys } from './support/request.ts'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { prerender } from 'react-dom/static'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import { personAction, phoneAction, removePersonAction, removePhoneAction, tryCallAction } from '../src/app/on-call/actions.ts'
import SchedulePage from '../src/app/on-call/schedule/page.tsx'
import { TeamList } from '../src/components/on-call-editor.tsx'
import { Team } from '../src/components/on-call.tsx'
import { callAccess, callRound, phoneViews } from '../src/lib/on-call/calls.ts'
import { readOnCall } from '../src/lib/on-call/store.ts'
import type { OnCallState } from '../src/lib/on-call/types.ts'
import { NOW, team } from './support/fixtures.ts'

/** The real page, actions and schedule. Only the sign-in of Google, Slack and Twilio are made up. */
const ANA = '+15550100111'
const ZONE = 'America/Argentina/Buenos_Aires'
const PHONE = { number: ANA, timeZone: ZONE }
const IDLE = { error: null, done: 0 }
const MINUTE = 60_000

let called: string[]
let twilio: () => Response
let now = NOW

const save = (over: Partial<OnCallState> = {}) => writeFileSync('data/on-call.json', JSON.stringify(team(over)))
const connectTwilio = () => {
  for (const [name, value] of Object.entries({ ACCOUNT: 'AC1', KEY: 'SK1', SECRET: 'a-secret', FROM: '+15550100100' })) {
    vi.stubEnv(`ON_CALL_TWILIO_${name}`, value)
  }
}

beforeEach(() => {
  // jsdom has no dialogs: these two do what the browser does.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; fireEvent(this, new Event('close')) } },
  })
  // Each test is an hour later, because the portal remembers who asked for a call.
  now += 60 * MINUTE
  vi.useFakeTimers({ toFake: ['Date'], now })
  vi.stubEnv('K_SERVICE', 'on-call-portal')
  vi.stubEnv('IAP_AUDIENCE', AUDIENCE)
  vi.spyOn(console, 'error')
  called = []
  twilio = () => Response.json({ sid: 'CA1' }, { status: 201 })
  connect(now, (address, init) => {
    if (!address.startsWith('https://api.twilio.com/')) return signInKeys(address)
    called.push(new URLSearchParams(String(init?.body)).get('To') as string)
    return twilio()
  })
  mkdirSync('data', { recursive: true })
  save()
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  vi.useRealTimers()
})

type Action = (state: typeof IDLE, form: FormData) => Promise<{ error: string | null }>
const send = async (action: Action, email: string | null, fields: Record<string, string | File>) => {
  const form = new FormData()
  for (const [name, value] of Object.entries({ version: '3', ...fields })) form.set(name, value)
  const { result, store } = asRequest(email ? signedIn(email) : {}, 'action', () => action(IDLE, form))
  return { error: (await result).error, refreshed: store.pendingRevalidatedTags?.length ?? 0 }
}
const page = async (email: string | null) => {
  const { result } = asRequest(email ? signedIn(email) : {}, 'render', () => prerender(<SchedulePage />))
  document.body.innerHTML = await new Response((await result).prelude).text()
  return document.body
}
const words = (element: Element) => (element.textContent ?? '').replace(/\s+/g, ' ')
const panel = (body: HTMLElement, title: string) => words(within(body).getByText(title).closest('details') as HTMLElement)

test('people save and remove their own phone, and the history never has the number', async () => {
  const saved = await send(phoneAction, 'beto@acme.test', { id: 'beto', number: '+1 (555) 010-0122', timeZone: 'Europe/Madrid' })
  assert.equal(saved.error, null)
  assert.ok(saved.refreshed > 0)
  let state = await readOnCall()
  assert.deepEqual(state.phones, { beto: { number: '+15550100122', timeZone: 'Europe/Madrid' } })
  assert.deepEqual([state.changes[0]?.by, state.changes[0]?.text], ['Beto Ruiz', 'Saved their own phone'])
  // Without a number, only the zone changes.
  assert.equal((await send(phoneAction, 'beto@acme.test', { version: '4', id: 'beto', number: '', timeZone: ZONE })).error, null)
  assert.deepEqual((await readOnCall()).phones, { beto: { number: '+15550100122', timeZone: ZONE } })
  assert.equal((await send(removePhoneAction, 'beto@acme.test', { version: '5', id: 'beto' })).error, null)
  state = await readOnCall()
  assert.deepEqual([state.phones, state.changes[0]?.text], [{}, 'Removed their own phone'])
  assert.doesNotMatch(JSON.stringify(state.changes), /555/)
})

test('a lead looks after the phones of the rest, and whoever leaves the team takes theirs along', async () => {
  assert.equal((await send(phoneAction, 'ana@acme.test', { id: 'caro', number: '+15550100133', timeZone: ZONE })).error, null)
  assert.equal((await readOnCall()).changes[0]?.text, 'Saved the phone of Caro Sosa')
  save({ phones: { caro: PHONE, ana: PHONE }, rotations: [{ from: '2026-12-21', onCall: ['ana', 'beto'], releases: ['ana', 'beto'] }] })
  assert.equal((await send(removePersonAction, 'ana@acme.test', { id: 'caro' })).error, null)
  assert.deepEqual(Object.keys((await readOnCall()).phones), ['ana'])
})

test('nobody changes the phone of somebody else, and what is not a phone is not saved', async () => {
  save({ phones: { ana: PHONE } })
  const good = { id: 'ana', number: '+15550100199', timeZone: ZONE }
  const outsider = 'You are not in the on-call team, so you cannot change the schedule.'
  assert.equal((await send(phoneAction, null, good)).error, outsider)
  assert.equal((await send(phoneAction, 'new@acme.test', good)).error, outsider)
  assert.equal((await send(phoneAction, 'beto@acme.test', good)).error, 'Only a lead can change the phone of somebody else.')
  assert.equal(
    (await send(removePhoneAction, 'beto@acme.test', { id: 'ana' })).error,
    'Only a lead can change the phone of somebody else.',
  )
  assert.equal((await send(removePhoneAction, 'beto@acme.test', { id: 'beto' })).error, 'Beto Ruiz has no phone here.')
  assert.equal((await send(phoneAction, 'ana@acme.test', { ...good, id: 'gone' })).error, 'That person is not in the team any more.')
  assert.match((await send(phoneAction, 'ana@acme.test', { ...good, version: '1' })).error ?? '', /Somebody changed the schedule/)
  for (const number of ['5550100199', '+0555010019', '+1555', '+1555010019912345', '+1555x100199', new File(['+1'], 'n')]) {
    assert.match((await send(phoneAction, 'beto@acme.test', { ...good, id: 'beto', number })).error ?? '', /Write the whole number/)
  }
  for (const timeZone of ['', 'Mars/Olympus']) {
    assert.equal((await send(phoneAction, 'beto@acme.test', { ...good, id: 'beto', timeZone })).error, 'Choose a time zone.')
  }
  assert.deepEqual((await readOnCall()).phones, { ana: PHONE })
})

test('the call to try it only goes to the phone of who asks, once a minute', async () => {
  const attempt = async (email: string | null) => (await asRequest(email ? signedIn(email) : {}, 'action', tryCallAction).result).error
  save({ phones: { ana: PHONE } })
  assert.equal(await attempt(null), 'You are not in the on-call team.')
  assert.equal(await attempt('new@acme.test'), 'You are not in the on-call team.')
  assert.equal(await attempt('ana@acme.test'), 'The portal is not connected to Twilio yet.')
  connectTwilio()
  assert.equal(await attempt('beto@acme.test'), 'Save your phone first.')
  assert.equal(await attempt('ana@acme.test'), null)
  assert.equal(await attempt('ana@acme.test'), 'Wait a minute before the next call.')
  assert.deepEqual(called, [ANA])
  vi.setSystemTime(now + MINUTE)
  twilio = () => Response.json({ code: 21219, message: `${ANA} is not verified` }, { status: 400 })
  assert.equal(await attempt('ana@acme.test'), 'The Twilio account is on trial, and can only call numbers verified there.')
  writeFileSync('data/on-call.json', '{ half')
  assert.equal(await attempt('ana@acme.test'), 'The call could not be made. Try again.')
  assert.doesNotMatch(vi.mocked(console.error).mock.calls.map((line) => line.map(String).join(' ')).join('\n'), /5550100/)
})

test('the page never has a whole number, not even for a lead', async () => {
  save({ phones: { ana: PHONE } })
  const body = await page('ana@acme.test')
  assert.match(panel(body, 'Team'), /Ana Paz.*Phone ends in 11.*Beto Ruiz.*Add phone/)
  assert.doesNotMatch(body.innerHTML, /5550100/)
  assert.match(panel(await page('beto@acme.test'), 'Team'), /Ana Paz.*Phone ends in 11.*Beto Ruiz.*Add phone.*Caro Sosa.*No phone yet/)
  assert.deepEqual(phoneViews(team({ phones: { ana: PHONE } })), { ana: { ends: '11', timeZone: ZONE } })
})

test('the page says what calls, and what is missing for that', async () => {
  const says = async () => panel(await page('beto@acme.test'), 'Calls after hours')
  assert.match(await says(), /Off.*Nobody is called yet.*From 18:00 to 09:00 and at weekends.*The shop is down.*Payments are too slow/)
  vi.stubEnv('ON_CALL_CALLS', 'on')
  save({ confirmed: false })
  assert.match(await says(), /Waiting.*The calls start when Slack is connected, Twilio is connected and a lead confirms the order/)
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
  connectTwilio()
  save({ phones: { ana: PHONE } })
  assert.match(await says(), /Incomplete.*No phone yet for Beto Ruiz/)
  save({ phones: { ana: PHONE, beto: PHONE } })
  assert.match(await says(), /On.*Urgent alerts after hours also call/)
  writeFileSync('data/on-call.json', '{ half')
  await callRound(callAccess() as NonNullable<ReturnType<typeof callAccess>>)
  save({ phones: { ana: PHONE, beto: PHONE } })
  assert.match(await says(), /Failing.*The on-call schedule could not be read\./)
})

test('while the calls are on, the team sees who they cannot reach', async () => {
  const show = () => words(render(<Team state={team({ phones: { beto: PHONE } })} me={null} now={now} />).container)
  assert.doesNotMatch(show(), /calls after hours/)
  cleanup()
  vi.stubEnv('ON_CALL_CALLS', 'on')
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
  connectTwilio()
  assert.match(show(), /The calls after hours cannot reach Ana Paz\. Add the phone in the schedule\./)
})

/** The list as a person of the team has it, with the actions of the server behind it. */
const list = async (me: string, canTry = true) => {
  const state = await readOnCall()
  const phones = { saved: phoneViews(state), me, hours: '18:00 to 09:00', canTry }
  render(<TeamList people={state.people} version={state.version} canEdit={me === 'ana'} phones={phones} />)
}
const click = (email: string, name: string | RegExp) =>
  asRequest(signedIn(email), 'action', () => userEvent.click(screen.getByRole('button', { name }))).result
const closed = () => waitFor(() => assert.ok(!screen.queryByRole('dialog')))

test('a person writes their phone, in the zone of their browser', async () => {
  await list('beto')
  assert.ok(!screen.queryByRole('button', { name: /phone.*Ana Paz/i }))
  await click('beto@acme.test', 'Add phone, Beto Ruiz')
  const dialog = screen.getByRole('dialog', { name: 'Your phone' })
  assert.equal(within(dialog).getByRole<HTMLSelectElement>('combobox').value, Intl.DateTimeFormat().resolvedOptions().timeZone)
  assert.ok(!within(dialog).queryByRole('button', { name: /Remove|Call me/ }))
  const number = within(dialog).getByRole<HTMLInputElement>('textbox')
  await userEvent.type(number, '555')
  await click('beto@acme.test', 'Save')
  await waitFor(() => assert.match(within(dialog).getByRole('alert').textContent ?? '', /Write the whole number/))
  await userEvent.clear(number)
  await userEvent.type(number, '+1 555 010 0122')
  await userEvent.selectOptions(within(dialog).getByRole('combobox'), 'Europe/Madrid')
  await click('beto@acme.test', 'Save')
  await closed()
  assert.deepEqual((await readOnCall()).phones, { beto: { number: '+15550100122', timeZone: 'Europe/Madrid' } })
})

test('a person tries the call and removes the phone, and a lead cannot try it for somebody else', async () => {
  connectTwilio()
  save({ phones: { ana: PHONE, beto: PHONE } })
  await list('ana')
  await click('ana@acme.test', 'Phone ends in 11, Beto Ruiz')
  assert.ok(screen.getByRole('dialog', { name: 'Phone of Beto Ruiz' }))
  assert.ok(!screen.queryByRole('button', { name: 'Call me to try it' }))
  await click('ana@acme.test', 'Cancel')
  await closed()
  await click('ana@acme.test', 'Phone ends in 11, Ana Paz')
  assert.equal(screen.getByRole<HTMLInputElement>('textbox').placeholder, 'Saved, ends in 11')
  await click('ana@acme.test', 'Call me to try it')
  await waitFor(() => assert.equal(screen.getByRole('status').textContent, 'Calling you now'))
  assert.deepEqual(called, [ANA])
  await click('ana@acme.test', 'Remove this phone')
  await closed()
  assert.deepEqual(Object.keys((await readOnCall()).phones), ['beto'])
})

test('changing the data of a person keeps the phone', async () => {
  save({ phones: { beto: PHONE } })
  const data = { id: 'beto', name: 'Beto R.', email: 'beto@acme.test', slackId: 'UBETO0001' }
  assert.equal((await send(personAction, 'ana@acme.test', data)).error, null)
  assert.deepEqual((await readOnCall()).phones, { beto: PHONE })
})
