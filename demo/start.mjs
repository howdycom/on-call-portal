// Runs the built portal with the data of a made-up company, in a folder of its own that is deleted at the end.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { schedule } from './company.mjs'

const root = path.resolve(import.meta.dirname, '..')
const folder = mkdtempSync(path.join(tmpdir(), 'on-call-portal-demo-'))
const today = new Date()
const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10)
mkdirSync(path.join(folder, 'data'))
writeFileSync(path.join(folder, 'data', 'on-call.json'), JSON.stringify(schedule(monday)))

const { PATH, HOME } = process.env
const portal = spawn(
  process.execPath,
  [path.join(root, 'node_modules/next/dist/bin/next'), 'start', root, '-H', '127.0.0.1', '-p', process.env.PORT ?? '4311'],
  {
    cwd: folder,
    stdio: 'inherit',
    // Only what the demo needs, so that no key of this computer gets in.
    env: {
      PATH,
      HOME,
      NODE_ENV: 'production',
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(root, 'demo/network.mjs')).href}`,
      PORTAL_DEMO: '1',
      PORTAL_CONFIG: path.join(root, 'config/example.json'),
      GITHUB_TOKEN: 'demo',
      ON_CALL_SLACK_TOKEN: 'demo',
      ON_CALL_SENTRY_TOKEN: 'demo',
      ON_CALL_DATADOG_TOKEN: 'demo',
      // Empty, or Next takes the one in the .env of this folder. The copilot needs Claude, which the demo does not reach.
      ANTHROPIC_API_KEY: '',
      ON_CALL_CALLS: '',
      ON_CALL_TWILIO_SECRET: '',
    },
  },
)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => portal.kill(signal))
portal.on('exit', (code) => {
  rmSync(folder, { recursive: true, force: true })
  process.exitCode = code ?? 0
})
