import assert from 'node:assert/strict'
import { readdir, rm, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { test, vi } from 'vitest'
import { cached, readDisk, writeDisk } from '../src/lib/cache.ts'

const TTL = 1000
const START = Date.parse('2026-12-22T14:00:00Z')

function clock() {
  const time = { now: START }
  vi.spyOn(Date, 'now').mockImplementation(() => time.now)
  return time
}

/** Loads one, two, three… so it is clear which load an answer comes from. */
const counter = () => {
  let count = 0
  return vi.fn(async () => ++count)
}

/** A load that goes on behind the page ends once its copy is on disk. */
async function savedBehind(key: string, data: unknown) {
  await vi.waitFor(async () => assert.equal((await readDisk(key))?.data, data))
  await wait(5)
}

test('a fresh copy is served without loading again, and pages that ask at once share one load', async () => {
  clock()
  const load = counter()
  const both = await Promise.all([cached('fresh', TTL, load), cached('fresh', TTL, load)])
  assert.deepEqual(both, [
    { state: 'ok', data: 1, at: START },
    { state: 'ok', data: 1, at: START },
  ])
  assert.deepEqual(await cached('fresh', TTL, load), { state: 'ok', data: 1, at: START })
  assert.equal(load.mock.calls.length, 1)
})

test('an old copy is served at once while a new one loads, and one from long ago waits for it', async () => {
  const time = clock()
  const load = counter()
  await cached('old', TTL, load)
  time.now += TTL * 2
  assert.deepEqual(await cached('old', TTL, load), { state: 'ok', data: 1, at: START })
  await savedBehind('old', 2)
  assert.deepEqual(await cached('old', TTL, load), { state: 'ok', data: 2, at: START + TTL * 2 })
  time.now += TTL * 20
  assert.deepEqual(await cached('old', TTL, load), { state: 'ok', data: 3, at: time.now })
})

test('a forced load always asks again', async () => {
  clock()
  const load = counter()
  await cached('forced', TTL, load)
  assert.deepEqual(await cached('forced', TTL, load, { force: true }), { state: 'ok', data: 2, at: START })
})

test('a failure is told, and it is tried again only after a while', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const time = clock()
  const load = vi.fn(async (): Promise<number> => {
    throw new Error('It is down')
  })
  const failed = { state: 'error', error: 'It is down', at: START }
  assert.deepEqual(await cached('failed', TTL, load), failed)
  time.now += 10_000
  assert.deepEqual(await cached('failed', TTL, load), failed)
  assert.equal(load.mock.calls.length, 1)
  time.now += 20_000
  load.mockImplementation(async () => 7)
  assert.deepEqual(await cached('failed', TTL, load), { state: 'ok', data: 7, at: time.now })
})

test('a failure keeps the last good copy and says why it is not newer', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  const time = clock()
  await cached('kept', TTL, async () => 1)
  time.now += TTL * 20
  const load = () => Promise.reject('no reason')
  assert.deepEqual(await cached('kept', TTL, load), { state: 'ok', data: 1, at: START, refreshError: 'no reason' })
})

test('a portal that just started uses the copy on disk', async () => {
  clock()
  await writeDisk('on/disk', { data: 'saved', at: START })
  assert.deepEqual(await readdir('.cache').then((names) => names.filter((name) => name.startsWith('on'))), ['on_disk.json'])
  const load = vi.fn(async () => 'loaded')
  assert.deepEqual(await cached('on/disk', TTL, load), { state: 'ok', data: 'saved', at: START })
  assert.equal(load.mock.calls.length, 0)
})

test('a disk that cannot be read or written does not stop the portal', async () => {
  clock()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  assert.equal(await readDisk('never-saved'), null)
  assert.equal(warn.mock.calls.length, 0)
  await rm('.cache', { recursive: true, force: true })
  await writeFile('.cache', 'a file where the folder goes')
  assert.deepEqual(await cached('no-disk', TTL, async () => 1), { state: 'ok', data: 1, at: START })
  assert.deepEqual(
    warn.mock.calls.map(([text]) => text),
    ['Ignoring unreadable cache for no-disk', 'Could not save cache for no-disk'],
  )
  await rm('.cache')
})
