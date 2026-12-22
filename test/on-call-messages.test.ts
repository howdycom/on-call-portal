import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { beforeEach, test, vi } from 'vitest'
import { notifyProblem, notifyRound } from '../src/lib/on-call/notify.ts'
import { announcement, plainMention, reminders, sendDueMessages, slackMention } from '../src/lib/on-call/slack.ts'
import type { OnCallState } from '../src/lib/on-call/types.ts'
import { loadOverview } from '../src/lib/overview.ts'
import { NOW, team } from './support/fixtures.ts'
import { answerWeb } from './support/web.ts'

vi.mock('../src/lib/overview.ts')

const FILE = 'data/on-call.json'
const save = async (state: OnCallState) => {
  await mkdir('data', { recursive: true })
  await writeFile(FILE, JSON.stringify(state))
}
const saved = async () => JSON.parse(await readFile(FILE, 'utf8')) as OnCallState

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => undefined))

/** Slack, with what was written there. It refuses the messages to the places given. */
function slack(...refuses: string[]) {
  const written: { channel: string; text: string }[] = []
  answerWeb((_url, init) => {
    const message = JSON.parse(String(init.body)) as { channel: string; text: string }
    if (refuses.includes(message.channel)) return Response.json({ ok: false })
    written.push(message)
    return Response.json({ ok: true })
  })
  return written
}

test('a person without a Slack ID is named, and a week without anybody says so', () => {
  const [ana, , caro] = team().people
  assert.deepEqual([ana, caro].map((person) => person && slackMention(person)), ['<@UANA00001>', 'Caro Sosa'])
  const empty = team({ rotations: [] })
  assert.equal(
    announcement(empty, '2026-12-21', plainMention).text,
    'Morning team! This week nobody is on call, with nobody as backup, and nobody runs the releases.',
  )
  assert.deepEqual(reminders(empty, '2026-12-21', plainMention), [])
})

test('the weekly message tells the days that nobody has, and a single day by its name', () => {
  const cover = (from: string, to: string, personId: string) => ({ id: from, slot: 'releases' as const, from, to, personId, note: '' })
  const covers = [cover('2026-12-23', '2026-12-23', 'gone'), cover('2026-12-26', '2026-12-27', 'beto')]
  const { text } = announcement(team({ covers }), '2026-12-21', plainMention)
  assert.match(text, /Nobody is running the releases on Wed 23 Dec\./)
  assert.match(text, /@Beto Ruiz is running the releases from Sat 26 Dec to Sun 27 Dec\./)
  const told = reminders(team({ covers }), '2026-12-21', plainMention).map(({ to }) => 'person' in to && to.person.id)
  assert.deepEqual(told, ['ana', 'caro', 'caro', 'beto'])
  const alone = team({ rotations: [{ from: '2026-12-21', onCall: ['ana'], releases: ['ana'] }] })
  assert.doesNotMatch(reminders(alone, '2026-12-21', plainMention)[0]?.text ?? '', /backup/)
})

const MONDAY = Date.parse('2026-12-21T12:30:00Z')
const THURSDAY = Date.parse('2026-12-24T13:30:00Z')

test('the message of the week goes out once', async () => {
  await save(team())
  const written = slack()
  await sendDueMessages({ token: 'token', channel: 'C1' }, MONDAY)
  await sendDueMessages({ token: 'token', channel: 'C1' }, MONDAY)
  assert.deepEqual(
    written.map(({ channel }) => channel),
    ['C1'],
  )
  assert.deepEqual((await saved()).sent, ['week-2026-12-21'])
})

test('a message that Slack refuses is tried again, and somebody without a Slack ID gets none', async () => {
  const rotations = [{ from: '2026-12-21', onCall: ['ana', 'beto'], releases: ['ana', 'caro'] }]
  await save(team({ rotations }))
  const settings = { token: 'token', channel: 'C1' }
  slack('UBETO0001')
  await sendDueMessages(settings, THURSDAY)
  assert.deepEqual((await saved()).sent, [])
  const written = slack()
  await sendDueMessages(settings, THURSDAY)
  assert.deepEqual(
    written.map(({ channel }) => channel),
    ['UBETO0001'],
  )
  assert.deepEqual((await saved()).sent, ['reminder-onCall-beto-2026-12-28'])
})

test('a round that fails is told in the portal until one works', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  await save(team({ people: [] }))
  assert.equal(notifyProblem(), null)
  await notifyRound('token')
  assert.equal(notifyProblem(), 'The portal does not know the Slack ID of who is on call or of the backup.')
  await save(team({ confirmed: false }))
  await notifyRound('token')
  assert.equal(notifyProblem(), null)
})

test('two rounds at once count as one, and a failure without words still says something', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  await save(team({ seen: { C0000000001: '1.0', C0000000002: '1.0', C0000000003: '1.0', C0000000004: '1.0' } }))
  const web = answerWeb(() => Response.json({ ok: true, messages: [{ ts: '1.0' }] }))
  await Promise.all([notifyRound('token'), notifyRound('token')])
  assert.equal(web.mock.calls.length, 4)
  answerWeb(() => Object.assign(Response.json({}), { json: () => Promise.reject('nothing') }))
  await notifyRound('token')
  assert.equal(notifyProblem(), 'Slack did not answer.')
})

test('a round looks at what the portal finds only when that is on', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  await save(team())
  answerWeb(() => Response.json({ ok: true, messages: [] }))
  const look = vi.mocked(loadOverview).mockReset().mockRejectedValue(new Error('Production did not answer.'))
  await notifyRound('token')
  assert.deepEqual([look.mock.calls.length, notifyProblem()], [0, null])
  vi.stubEnv('ON_CALL_SLACK_DM_FINDINGS', 'on')
  await notifyRound('token')
  assert.deepEqual([look.mock.calls.length, notifyProblem()], [1, 'Production did not answer.'])
})

test('when the alerts of Slack or another product cannot be read, what the portal finds is still told', async () => {
  const clock = vi.spyOn(Date, 'now')
  const known = { product: 'studio' as const, since: NOW, checkedAt: NOW, told: 'critical' as const, gone: null }
  vi.stubEnv('ON_CALL_SLACK_DM_FINDINGS', 'on')
  await save(
    team({
      seen: { C0000000001: '1.0', C0000000002: '1.0', C0000000003: '1.0', C0000000004: '1.0' },
      found: { 'task-studio-captions': known },
    }),
  )
  const written: string[] = []
  answerWeb((url, init) => {
    if (url.href.includes('chat.postMessage')) written.push((JSON.parse(String(init.body)) as { text: string }).text)
    return Response.json({ ok: true, messages: [] })
  })
  const site = { id: 'endpoint-shop-API', kind: 'site', product: 'shop', severity: 'critical', title: 'API is not answering' }
  for (const minute of [0, 2, 3]) {
    const at = NOW + minute * 60_000
    clock.mockReturnValue(at)
    vi.mocked(loadOverview).mockResolvedValue({
      open: [{ ...site, detail: 'The health check failed.', url: null }],
      results: [
        { product: { id: 'shop' }, gaps: [], health: { endpoints: { at } } },
        { product: { id: 'studio' }, gaps: ['Tasks'] },
      ],
      slack: { state: 'error', error: 'down', at },
    } as never)
    await notifyRound('token')
  }
  assert.equal(notifyProblem(), null)
  assert.deepEqual(Object.keys((await saved()).found), ['task-studio-captions', 'endpoint-shop-API'])
  assert.deepEqual(written, ['New problem in Shop: API is not answering. The health check failed.'])
})
