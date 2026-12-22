import { deflateRawSync } from 'node:zlib'
import { vi } from 'vitest'

/** Answers every request of the portal. */
export const answerWeb = (answer: (url: URL, init: RequestInit) => Response | Promise<Response>) =>
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => answer(new URL(String(input)), init))

type Route = unknown | ((url: URL, body: Record<string, unknown>) => unknown)

/** Answers each request with the first route that its address contains. What no route answers makes the test fail. */
export const answerRoutes = (routes: Record<string, Route>) =>
  answerWeb((url, init) => {
    const found = Object.entries(routes).find(([part]) => decodeURIComponent(url.href).includes(part))
    if (!found) throw new Error(`Nothing answers ${url.href}`)
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    const value = typeof found[1] === 'function' ? found[1](url, body) : found[1]
    return value instanceof Response ? value : Response.json(value)
  })

/** A zip with one file, as GitHub gives the artifacts of a run. */
export function zipOf(content: string, compressed = true): Buffer {
  const name = Buffer.from('record.json')
  const data = compressed ? deflateRawSync(Buffer.from(content)) : Buffer.from(content)
  const header = Buffer.alloc(30)
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt16LE(name.length, 26)
  const directory = Buffer.alloc(46)
  directory.writeUInt32LE(0x02014b50, 0)
  directory.writeUInt16LE(compressed ? 8 : 0, 10)
  directory.writeUInt32LE(data.length, 20)
  return Buffer.concat([header, name, data, directory, name])
}

export const zipAnswer = (record: unknown) => () => new Response(new Uint8Array(zipOf(JSON.stringify(record))))
