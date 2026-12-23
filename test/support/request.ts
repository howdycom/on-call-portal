// As the server of Next does before anything else. So this file has to be the first one of the portal that a test imports.
import 'next/dist/server/node-environment-baseline.js'
import { generateKeyPairSync, sign } from 'node:crypto'
import { workAsyncStorage, type WorkStore } from 'next/dist/server/app-render/work-async-storage.external.js'
import { workUnitAsyncStorage, type WorkUnitStore } from 'next/dist/server/app-render/work-unit-async-storage.external.js'

/** The sign-in of Google, with a key of the tests. */
export const AUDIENCE = '/projects/1/locations/here/services/portal'
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** What Google adds to the requests of a person that it signed in. */
export function signedIn(email: string, now = Date.now()) {
  const seconds = Math.floor(now / 1000)
  const claims = { iss: 'https://cloud.google.com/iap', aud: AUDIENCE, iat: seconds, exp: seconds + 600, email }
  const body = `${encode({ alg: 'ES256', kid: 'one' })}.${encode(claims)}`
  const signature = sign('sha256', Buffer.from(body), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return { 'x-goog-iap-jwt-assertion': `${body}.${signature.toString('base64url')}` }
}

export const signInKeys = (address: string): Response | null =>
  address.startsWith('https://www.gstatic.com/iap/')
    ? Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'one' }] })
    : null

/** Runs something as Next does for a request, so the pages and actions read real headers and really refresh the pages. */
export function asRequest<T>(headers: Record<string, string>, phase: 'render' | 'action', work: () => T): { result: T; store: WorkStore } {
  const store = { route: '/on-call', page: '/on-call/page', incrementalCache: {} } as unknown as WorkStore
  const unit = { type: 'request', phase, headers: new Headers(headers) } as unknown as WorkUnitStore
  return { result: workAsyncStorage.run(store, () => workUnitAsyncStorage.run(unit, work)), store }
}
