import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { beforeEach, test, vi } from 'vitest'
import { schedule } from '../demo/company.mjs'
import { connect } from '../demo/network.mjs'
import { register } from '../src/instrumentation.ts'

const start = vi.hoisted(() => ({ warmUp: vi.fn(), sendDueMessages: vi.fn(), notifyRound: vi.fn() }))
vi.mock('../src/lib/data.ts', () => ({ warmUp: start.warmUp }))
vi.mock('../src/lib/on-call/slack.ts', async (original) => ({
  ...(await original<typeof import('../src/lib/on-call/slack.ts')>()),
  sendDueMessages: start.sendDueMessages,
}))
vi.mock('../src/lib/on-call/notify.ts', async (original) => ({
  ...(await original<typeof import('../src/lib/on-call/notify.ts')>()),
  notifyRound: start.notifyRound,
}))

const calls = () => Object.values(start).map((item) => item.mock.calls.length)

beforeEach(() => {
  vi.useFakeTimers()
  for (const item of Object.values(start)) item.mockReset().mockResolvedValue(undefined)
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  return () => vi.useRealTimers()
})

test('nothing starts outside the server', async () => {
  vi.stubEnv('NEXT_RUNTIME', 'edge')
  await register()
  assert.deepEqual(calls(), [0, 0, 0])
})

test('without Slack, the portal only loads its data', async () => {
  await register()
  await vi.advanceTimersByTimeAsync(180_000)
  assert.deepEqual(calls(), [1, 0, 0])
})

test('with a token, who is on call hears about new messages every minute', async () => {
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
  await register()
  await vi.advanceTimersByTimeAsync(120_000)
  assert.deepEqual(calls(), [1, 0, 3])
  assert.deepEqual(start.notifyRound.mock.calls[0], ['token'])
})

test('with a channel too, the messages of the week go out, and one that fails does not stop the next', async () => {
  const told = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.stubEnv('ON_CALL_SLACK_TOKEN', 'token')
  vi.stubEnv('ON_CALL_SLACK_CHANNEL', 'C1')
  start.sendDueMessages.mockRejectedValueOnce(new Error('down'))
  await register()
  await vi.advanceTimersByTimeAsync(60_000)
  assert.equal(start.sendDueMessages.mock.calls.length, 2)
  assert.deepEqual(start.sendDueMessages.mock.calls[0]?.[0], { token: 'token', channel: 'C1' })
  assert.deepEqual(
    told.mock.calls.map(([text]) => text),
    ['Could not send Slack messages'],
  )
})

test('with the calls on, the urgent alerts are looked for every minute, also without direct messages', async () => {
  let read = 0
  vi.setSystemTime(Date.parse('2026-12-22T23:00:00Z'))
  mkdirSync('data', { recursive: true })
  writeFileSync('data/on-call.json', JSON.stringify(schedule('2026-12-21')))
  connect(Date.now(), (address) => {
    read += Number(address.includes('conversations.history'))
    return null
  })
  for (const name of ['SLACK_TOKEN', 'TWILIO_ACCOUNT', 'TWILIO_KEY', 'TWILIO_SECRET', 'TWILIO_FROM']) vi.stubEnv(`ON_CALL_${name}`, 'x')
  vi.stubEnv('ON_CALL_SLACK_DM', 'off')
  await register()
  await vi.advanceTimersByTimeAsync(60_000)
  assert.equal(read, 0)
  vi.stubEnv('ON_CALL_CALLS', 'on')
  await register()
  await vi.waitFor(() => assert.equal(read, 3))
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(() => assert.equal(read, 6))
  assert.equal(start.notifyRound.mock.calls.length, 0)
})
