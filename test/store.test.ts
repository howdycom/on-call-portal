import assert from 'node:assert/strict'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { beforeEach, test, vi } from 'vitest'
import { changeIn, changeOnCall, inBucket, readOnCall } from '../src/lib/on-call/store.ts'
import { team } from './support/fixtures.ts'
import { answerWeb } from './support/web.ts'

vi.mock('../src/lib/tokens.ts', () => ({ googleToken: async () => 'token' }))
beforeEach(() => rm('data', { recursive: true, force: true }))

test('a portal without a schedule starts with an empty one', async () => {
  const { version, people, confirmed } = await readOnCall()
  assert.deepEqual([version, people, confirmed], [0, [], false])
})

test('changes are saved one after the other, and one that fails does not stop the next', async () => {
  const add = (text: string) =>
    changeOnCall(null, (state) => ({ ...state, version: state.version + 1, sent: [...state.sent, text] }))
  const broken = changeOnCall(null, () => {
    throw new Error('not allowed')
  })
  await Promise.all([add('one'), assert.rejects(broken, /not allowed/), add('two')])
  const state = await readOnCall()
  assert.deepEqual([state.version, state.sent], [2, ['one', 'two']])
  assert.deepEqual(await readdir('data'), ['on-call.json'])
})

test('a schedule that cannot be read is never replaced with an empty one', async () => {
  await mkdir('data')
  await writeFile('data/on-call.json', '{ half')
  await assert.rejects(readOnCall(), /The on-call schedule could not be read/)
  await assert.rejects(
    changeOnCall(null, (state) => state),
    /The on-call schedule could not be read/,
  )
})

test('hosted, the schedule lives in the bucket, which has to say which copy it gives', async () => {
  vi.stubEnv('ON_CALL_BUCKET', 'somewhere')
  answerWeb((url) => {
    assert.match(url.pathname, /\/b\/somewhere\/o\/on-call\.json$/)
    return Response.json(team(), { headers: { 'x-goog-generation': '4' } })
  })
  assert.equal((await readOnCall()).people.length, 3)
  answerWeb(() => Response.json(team()))
  await assert.rejects(readOnCall(), (error) => {
    assert.match(String((error as Error).cause), /did not say which copy it is/)
    return true
  })
})

test('a bucket that refuses the write for another reason is told, not tried again', async () => {
  const web = answerWeb((_url, init) =>
    init.method === 'POST'
      ? new Response('no', { status: 403 })
      : Response.json(team(), { headers: { 'x-goog-generation': '4' } }),
  )
  await assert.rejects(
    changeIn(inBucket('somewhere'), 3, (state) => state),
    /cannot read this/,
  )
  assert.equal(web.mock.calls.length, 2)
})

test('a schedule that never stops changing is not written over', async () => {
  const read = vi.fn(async () => ({ state: team(), copy: '1' }))
  await assert.rejects(
    changeIn({ read, write: async () => false }, null, (state) => state),
    /it kept changing/,
  )
  assert.equal(read.mock.calls.length, 5)
})
