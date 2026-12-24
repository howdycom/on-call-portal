// Loaded before the portal by "npm run demo". It answers for everything outside this computer, so the demo needs no accounts
// and nothing leaves it.
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'
import { company } from './company.mjs'

const HEALTHY = /^https:\/\/[a-z-]+\.example\.com\//
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** What the outside world of Acme answers to each request, as it was at a moment. */
export function worldAt(now) {
  const { github, google, slack, sentry, datadog } = company(now)
  return (address, body) => {
    const { host, pathname, searchParams } = new URL(address)
    if (host === 'api.github.com') {
      const found = github(pathname, searchParams, body)
      if (Buffer.isBuffer(found)) return new Response(found)
      return found ? json(found) : json({ message: 'Not Found' }, 404)
    }
    if (host.endsWith('.googleapis.com')) {
      const found = google(host, pathname, searchParams)
      return found ? json(found) : json({ error: { status: 'NOT_FOUND' } }, 404)
    }
    if (host === 'slack.com') return json(slack(pathname.replace('/api/', ''), searchParams))
    if (host === 'sentry.io') {
      const found = sentry(pathname, searchParams)
      return found ? json(found) : json({ detail: 'The requested resource does not exist' }, 404)
    }
    if (host === 'api.datadoghq.com') {
      const found = datadog(pathname, searchParams, body)
      return found ? json(found) : json({ errors: ['Not found'] }, 404)
    }
    if (HEALTHY.test(address)) return json({ status: 'ok' })
    throw new TypeError(`The demo does not reach ${host}`)
  }
}

/**
 * Takes the place of the network. The tests can answer for more services: what they leave without an answer goes to Acme.
 *
 * @param {number} now
 * @param {(address: string, init?: RequestInit) => Response | null} [more]
 */
export function connect(now, more = () => null, delay = () => 0) {
  const answer = worldAt(now)
  globalThis.fetch = async (input, init) => {
    const address = typeof input === 'string' ? input : (input.url ?? input.href)
    await wait(delay())
    return more(address, init) ?? answer(address, init?.body ? JSON.parse(init.body) : undefined)
  }
}

/** Takes the place of the network, and of the sessions of gh and gcloud. */
export function install() {
  connect(Date.now(), undefined, () => 40 + Math.random() * 120)
  const execFile = () => {
    throw new Error('The demo does not run other programs.')
  }
  execFile[promisify.custom] = async (_program, args) => ({ stdout: args.includes('account') ? 'ada@example.com' : 'demo', stderr: '' })
  childProcess.execFile = execFile
  syncBuiltinESMExports()
}

if (process.env.PORTAL_DEMO) install()
