import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, vi } from 'vitest'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

/**
 * Every file runs in an empty folder, with no network, no commands and no keys. So a test can never read or change the real
 * schedule, use the sessions of this computer or write to Slack.
 */
const before = process.cwd()
const folder = mkdtempSync(path.join(tmpdir(), 'on-call-portal-'))
process.chdir(folder)
for (const name of Object.keys(process.env)) {
  if (/^(ANTHROPIC_|K_SERVICE|IAP_AUDIENCE|GITHUB_|ON_CALL_|PORTAL_|NEXT_RUNTIME)/.test(name)) delete process.env[name]
}

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('A test tried to use the network'))
  vi.mocked(execFile)
    .mockReset()
    .mockImplementation((() => {
      throw new Error('A test tried to run a command')
    }) as never)
})

afterAll(() => {
  process.chdir(before)
  rmSync(folder, { recursive: true, force: true })
})
