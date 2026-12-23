import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { SETTINGS } from '../config.ts'
import { HttpError, send } from '../http.ts'
import { googleToken } from '../tokens.ts'
import { RuleError } from './changes.ts'
import type { OnCallState, Person } from './types.ts'

const FILE = path.join(process.cwd(), 'data', 'on-call.json')
const OBJECT = 'on-call.json'
const STORAGE = 'https://storage.googleapis.com'
const TRIES = 5
const { firstLead } = SETTINGS.onCall
/** Only a lead can add people, so without a schedule the configuration says who starts. */
const FIRST: Person[] = firstLead ? [{ id: 'first-lead', ...firstLead, slackId: null, lead: true }] : []
const EMPTY: OnCallState = {
  version: 0,
  people: FIRST,
  rotations: [],
  confirmed: false,
  covers: [],
  changes: [],
  sent: [],
  seen: {},
  found: {},
  phones: {},
  calls: null,
}

/** The schedule, and which copy of it this is, so that writing can tell whether somebody else wrote in between. */
interface Copy {
  state: OnCallState
  copy: string
}

interface Place {
  read(): Promise<Copy>
  /** False when the copy is no longer the last one, and then nothing is written. */
  write(state: OnCallState, copy: string): Promise<boolean>
}

const parse = (text: string): OnCallState => ({ ...EMPTY, ...(JSON.parse(text) as Partial<OnCallState>) })
/** The generation that Cloud Storage takes as "only if there is nothing yet". */
const NOTHING_YET = '0'
const print = (state: OnCallState) => `${JSON.stringify(state, null, 2)}\n`

const onThisComputer: Place = {
  async read() {
    try {
      return { state: parse(await readFile(FILE, 'utf8')), copy: '' }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { state: EMPTY, copy: '' }
      throw new Error('The on-call schedule could not be read.', { cause: error })
    }
  },
  async write(state) {
    await mkdir(path.dirname(FILE), { recursive: true })
    const temporary = `${FILE}.${process.pid}.tmp`
    await writeFile(temporary, print(state))
    await rename(temporary, FILE)
    return true
  },
}

/** Cloud Storage refuses a write over a copy that is not the last one, so two portals at once cannot undo each other. */
export const inBucket = (bucket: string, tokenOf: () => Promise<string> = googleToken): Place => ({
  async read() {
    const url = `${STORAGE}/storage/v1/b/${bucket}/o/${encodeURIComponent(OBJECT)}?alt=media`
    try {
      const answer = await send('Google Cloud', url, { token: await tokenOf() })
      const copy = answer.headers.get('x-goog-generation')
      if (!copy) throw new Error('Cloud Storage did not say which copy it is.')
      return { state: parse(await answer.text()), copy }
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) return { state: EMPTY, copy: NOTHING_YET }
      throw new Error('The on-call schedule could not be read.', { cause: error })
    }
  },
  async write(state, copy) {
    const query = new URLSearchParams({ uploadType: 'media', name: OBJECT, ifGenerationMatch: copy })
    const url = `${STORAGE}/upload/storage/v1/b/${bucket}/o?${query}`
    try {
      await send('Google Cloud', url, { token: await tokenOf(), method: 'POST', body: state })
      return true
    } catch (error) {
      if (error instanceof HttpError && error.status === 412) return false
      throw error
    }
  },
})

const place = (): Place => (process.env.ON_CALL_BUCKET ? inBucket(process.env.ON_CALL_BUCKET) : onThisComputer)

/** The schedule lives in one file: on this computer, or in a bucket when the portal is hosted. */
export const readOnCall = async (): Promise<OnCallState> => (await place().read()).state

/** Makes a change on the last copy. One made on an old copy of the page is refused instead of undoing somebody else's. */
export async function changeIn(
  where: Place,
  seenVersion: number | null,
  change: (state: OnCallState) => OnCallState,
): Promise<OnCallState> {
  for (let attempt = 0; attempt < TRIES; attempt++) {
    const { state, copy } = await where.read()
    if (seenVersion !== null && seenVersion !== state.version) {
      throw new RuleError('Somebody changed the schedule while you were editing. Look at it again and repeat your change.')
    }
    const next = change(state)
    if (await where.write(next, copy)) return next
  }
  throw new Error('The on-call schedule could not be saved, because it kept changing.')
}

const queue = globalThis as { __onCallWrites?: Promise<unknown> }

/** Changes run one at a time. */
export function changeOnCall(seenVersion: number | null, change: (state: OnCallState) => OnCallState): Promise<OnCallState> {
  const run = () => changeIn(place(), seenVersion, change)
  const result = (queue.__onCallWrites ?? Promise.resolve()).then(run, run)
  queue.__onCallWrites = result.catch(() => undefined)
  return result
}
