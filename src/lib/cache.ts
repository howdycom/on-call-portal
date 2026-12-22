import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Snapshot } from './types.ts'

interface Stored<T> {
  data: T
  at: number
}

interface Entry {
  stored: Stored<unknown> | null
  inflight: Promise<void> | null
  error: { message: string; at: number } | null
  loadedFromDisk: boolean
}

const CACHE_DIR = path.join(process.cwd(), '.cache')
const RETRY_AFTER_ERROR_MS = 20_000
const TOO_OLD_TTLS = 10

const store = ((globalThis as { __portalCache?: Map<string, Entry> }).__portalCache ??= new Map<string, Entry>())

const fileFor = (key: string) => path.join(CACHE_DIR, `${key.replace(/[^a-z0-9.-]+/gi, '_')}.json`)

export async function readDisk<T>(key: string): Promise<Stored<T> | null> {
  try {
    return JSON.parse(await readFile(fileFor(key), 'utf8')) as Stored<T>
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`Ignoring unreadable cache for ${key}`, error)
    return null
  }
}

export async function writeDisk<T>(key: string, stored: Stored<T>): Promise<void> {
  await mkdir(CACHE_DIR, { recursive: true })
  const target = fileFor(key)
  const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(temporary, JSON.stringify(stored))
  await rename(temporary, target)
}

function refresh<T>(key: string, entry: Entry, load: () => Promise<T>): Promise<void> {
  entry.inflight ??= load()
    .then(async (data) => {
      entry.stored = { data, at: Date.now() }
      entry.error = null
      await writeDisk(key, entry.stored).catch((error: unknown) => console.warn(`Could not save cache for ${key}`, error))
    })
    .catch((error: unknown) => {
      console.error(`Could not load ${key}`, error)
      entry.error = { message: error instanceof Error ? error.message : String(error), at: Date.now() }
    })
    .finally(() => {
      entry.inflight = null
    })
  return entry.inflight
}

/** Serves the last good copy at once and refreshes it behind the page. A copy left from long ago waits for a fresh one instead. */
export async function cached<T>(
  key: string,
  ttl: number,
  load: () => Promise<T>,
  options: { force?: boolean } = {},
): Promise<Snapshot<T>> {
  let entry = store.get(key)
  if (!entry) {
    entry = { stored: null, inflight: null, error: null, loadedFromDisk: false }
    store.set(key, entry)
  }
  if (!entry.stored && !entry.loadedFromDisk) {
    entry.loadedFromDisk = true
    const saved = await readDisk<T>(key)
    entry.stored ??= saved
  }
  const stale = !entry.stored || Date.now() - entry.stored.at > ttl
  const recentlyFailed = entry.error !== null && Date.now() - entry.error.at < RETRY_AFTER_ERROR_MS
  const tooOld = !entry.stored || Date.now() - entry.stored.at > ttl * TOO_OLD_TTLS
  if (options.force) await refresh(key, entry, load)
  else if (tooOld && !recentlyFailed) await refresh(key, entry, load)
  else if (stale && !recentlyFailed) void refresh(key, entry, load)

  const stored = entry.stored as Stored<T> | null
  if (stored) {
    return { state: 'ok', data: stored.data, at: stored.at, ...(entry.error ? { refreshError: entry.error.message } : {}) }
  }
  const { message, at } = entry.error as NonNullable<Entry['error']>
  return { state: 'error', error: message, at }
}
