import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { beforeEach, test, vi } from 'vitest'
import { answerWeb } from './support/web.ts'

const MINUTE = 60_000
const time = { now: 0 }
let tokens: typeof import('../src/lib/tokens.ts')

beforeEach(async () => {
  time.now = Date.parse('2026-12-22T14:00:00Z')
  vi.spyOn(Date, 'now').mockImplementation(() => time.now)
  vi.resetModules()
  tokens = await import('../src/lib/tokens.ts')
})

/** Answers the commands of this computer, and says which ones were run. */
function answerCommands(answer: (command: string) => string | Error) {
  const ran: string[] = []
  vi.mocked(execFile).mockImplementation(((
    name: string,
    args: string[],
    _options: object,
    done: (error: Error | null, output?: { stdout: string }) => void,
  ) => {
    const command = [name, ...args].join(' ')
    ran.push(command)
    const result = answer(command)
    if (result instanceof Error) done(result)
    else done(null, { stdout: result })
  }) as never)
  return ran
}

test('on a computer, the portal uses its sessions and asks again only when they are old', async () => {
  const ran = answerCommands((command) => `${command}\n`)
  assert.equal(await tokens.githubToken(), 'gh auth token')
  assert.equal(await tokens.githubToken(), 'gh auth token')
  assert.equal(await tokens.googleToken(), 'gcloud auth print-access-token')
  assert.equal(await tokens.googleAccount(), 'gcloud config get-value account')
  assert.equal(ran.length, 3)
  time.now += 31 * MINUTE
  await tokens.githubToken()
  assert.equal(ran.length, 4)
})

test('without a session, the portal says how to start one and tries again the next time', async () => {
  let answer: string | Error = new Error('not found')
  const ran = answerCommands(() => answer)
  await assert.rejects(tokens.githubToken(), /There is no GitHub session on this computer. Run "gh auth login"/)
  answer = '  \n'
  await assert.rejects(tokens.googleToken(), /There is no Google Cloud session on this computer/)
  await assert.rejects(tokens.githubToken(), /There is no GitHub session/)
  answer = 'token'
  assert.deepEqual(await Promise.all([tokens.githubToken(), tokens.githubToken()]), ['token', 'token'])
  assert.equal(ran.filter((command) => command.startsWith('gh ')).length, 3)
})

test('hosted, Google Cloud gives the portal its own access', async () => {
  vi.stubEnv('K_SERVICE', 'on-call-portal')
  let status = 200
  const web = answerWeb((url, init) => {
    assert.equal(url.host, 'metadata.google.internal')
    assert.equal(new Headers(init.headers).get('metadata-flavor'), 'Google')
    return Response.json({ access_token: 'service', expires_in: 3600 }, { status })
  })
  assert.equal(await tokens.googleToken(), 'service')
  time.now += 54 * MINUTE
  assert.equal(await tokens.googleToken(), 'service')
  assert.equal(web.mock.calls.length, 1)
  time.now += 2 * MINUTE
  status = 500
  await assert.rejects(tokens.googleToken(), /did not give the portal its access \(500\)/)
})

test('a GitHub token of its own is used when there is no App', async () => {
  vi.stubEnv('K_SERVICE', 'on-call-portal')
  vi.stubEnv('GITHUB_TOKEN', 'own')
  assert.equal(await tokens.githubToken(), 'own')
})

test('hosted, the portal never falls back to the session of a person', async () => {
  vi.stubEnv('K_SERVICE', 'on-call-portal')
  await assert.rejects(tokens.githubToken(), /The portal has no GitHub App or token to read with/)
})
