import { execFile } from 'node:child_process'
import { sign } from 'node:crypto'
import { promisify } from 'node:util'
import { PRODUCTS } from './config.ts'
import { isHosted } from './hosted.ts'
import { request } from './http.ts'

const run = promisify(execFile)
const TOOL_PATH = ['/opt/homebrew/bin', '/usr/local/bin', process.env.PATH].filter(Boolean).join(':')
const RENEW_BEFORE_MS = 5 * 60_000

interface Token {
  value: string
  expires: number
}

const tokens = new Map<string, Promise<Token>>()

/** One token at a time for each service, however many pages ask for it. One that could not be had is asked for again. */
async function remembered(name: string, load: () => Promise<Token>): Promise<string> {
  const known = tokens.get(name)
  const token = await known?.catch(() => null)
  if (token && token.expires > Date.now()) return token.value
  if (tokens.get(name) === known) tokens.set(name, load())
  return (await (tokens.get(name) as Promise<Token>)).value
}

async function command(name: string, args: string[], minutes: number, hint: string): Promise<Token> {
  try {
    const { stdout } = await run(name, args, { env: { ...process.env, PATH: TOOL_PATH }, timeout: 20_000 })
    const value = stdout.trim()
    if (!value) throw new Error('empty answer')
    return { value, expires: Date.now() + minutes * 60_000 }
  } catch (cause) {
    throw new Error(hint, { cause })
  }
}

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** What a GitHub App signs to prove who it is. GitHub refuses one dated in the future or longer than ten minutes. */
export function appProof(appId: string, privateKey: string, now: number): string {
  const seconds = Math.floor(now / 1000)
  const content = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: seconds - 60, exp: seconds + 540, iss: appId })}`
  return `${content}.${sign('sha256', Buffer.from(content), privateKey).toString('base64url')}`
}

/** The portal only asks to read, even if one day the App is allowed to do more. */
const READ_ONLY = Object.fromEntries(
  ['actions', 'actions_variables', 'checks', 'contents', 'metadata', 'pull_requests', 'statuses'].map((name) => [name, 'read']),
)

async function appToken(appId: string, privateKey: string): Promise<Token> {
  const token = appProof(appId, privateKey, Date.now())
  const api = 'https://api.github.com'
  const { id } = await request<{ id: number }>('GitHub', `${api}/repos/${PRODUCTS[0]?.repo}/installation`, { token })
  const answer = await request<{ token: string; expires_at: string }>('GitHub', `${api}/app/installations/${id}/access_tokens`, {
    token,
    method: 'POST',
    body: { permissions: READ_ONLY },
  })
  return { value: answer.token, expires: Date.parse(answer.expires_at) - RENEW_BEFORE_MS }
}

export function githubToken(): Promise<string> {
  const { GITHUB_APP_ID: appId, GITHUB_APP_PRIVATE_KEY: privateKey, GITHUB_TOKEN: own } = process.env
  return remembered('github', async () => {
    if (appId && privateKey) return appToken(appId, privateKey)
    if (own) return { value: own, expires: Infinity }
    if (isHosted()) throw new Error('The portal has no GitHub App or token to read with.')
    return command('gh', ['auth', 'token'], 30, 'There is no GitHub session on this computer. Run "gh auth login".')
  })
}

const GOOGLE_HINT = 'There is no Google Cloud session on this computer. Run "gcloud auth login".'
const METADATA = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token'

async function serviceAccountToken(): Promise<Token> {
  const response = await fetch(METADATA, {
    headers: { 'metadata-flavor': 'Google' },
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error(`Google Cloud did not give the portal its access (${response.status}).`)
  const answer = (await response.json()) as { access_token: string; expires_in: number }
  return { value: answer.access_token, expires: Date.now() + answer.expires_in * 1000 - RENEW_BEFORE_MS }
}

export const googleToken = (): Promise<string> =>
  remembered('google', () =>
    isHosted() ? serviceAccountToken() : command('gcloud', ['auth', 'print-access-token'], 20, GOOGLE_HINT),
  )

/** The address of whoever is signed in to Google Cloud on this computer. */
export const googleAccount = (): Promise<string> =>
  remembered('google-account', () => command('gcloud', ['config', 'get-value', 'account'], 10, GOOGLE_HINT))
