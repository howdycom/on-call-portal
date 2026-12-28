// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { getAllByRole, queryByText } from '@testing-library/dom'
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime.js'
import { test, vi } from 'vitest'
import { connect } from '../demo/network.mjs'
import HealthPage from '../src/app/health/page.tsx'
import OnCallPage from '../src/app/on-call/page.tsx'
import GuidePage from '../src/app/on-call/guide/page.tsx'
import SchedulePage from '../src/app/on-call/schedule/page.tsx'
import QueuePage from '../src/app/pulls/page.tsx'
import { PullsHead } from '../src/components/pulls.tsx'
import { TIME_ZONE_LABEL } from '../src/lib/config.ts'
import { WATCHED_CHANNELS } from '../src/lib/on-call/notices.ts'
import { readOnCall } from '../src/lib/on-call/store.ts'
import { portalData } from '../src/lib/copilot/data.ts'
import { getMonitors } from '../src/lib/sources/datadog.ts'
import { getErrors } from '../src/lib/sources/sentry.ts'
import { loadDatabases, loadServices, loadTasks } from '../src/lib/sources/gcp.ts'
import { readScope } from '../src/lib/scope.ts'
import { loadStage } from '../src/lib/sources/stages.ts'
import { NOW } from './support/fixtures.ts'
import { search, serve, wordsOf } from './support/pages.tsx'
import { answerRoutes } from './support/web.ts'

// The shortest configuration: one product, no cloud, no Slack and nobody in the team yet.
vi.hoisted(() => {
  process.env.PORTAL_CONFIG = `${import.meta.dirname}/../config/minimal.json`
})

test('the first lead of the configuration can add the rest of the team', async () => {
  const { people, confirmed } = await readOnCall()
  assert.deepEqual(
    people.map(({ name, email, lead }) => [name, email, lead]),
    [['Ada', 'ada@example.com', true]],
  )
  assert.equal(confirmed, false)
})

test('pages say the hours and the products of the configuration, and leave out the channels it does not have', async () => {
  assert.equal(TIME_ZONE_LABEL, 'New York time')
  assert.deepEqual(WATCHED_CHANNELS, [])
  const schedule = wordsOf(await serve(<SchedulePage />))
  assert.match(schedule, /Turns change on Mondays at 10:00, New York time\./)
  assert.doesNotMatch(schedule, /Calls after hours|phone/)
  const now = await serve(<OnCallPage />)
  assert.match(wordsOf(now), /One team for App/)
  assert.doesNotMatch(wordsOf(now), /Also watch/)
  const guide = await serve(
    <SearchParamsContext.Provider value={new URLSearchParams()}>{await GuidePage()}</SearchParamsContext.Provider>,
  )
  for (const name of ['Channels to watch', 'Who to ask', 'Runbooks']) assert.equal(queryByText(guide, name), null, name)
})

test('without a merge queue the pull requests start with the open ones, and there is no way to a queue', async () => {
  await assert.rejects(QueuePage(search({ product: 'app' })), { digest: /^NEXT_REDIRECT;.*;\/pulls\/open\?product=app;/ })
  const head = await serve(
    <PullsHead current="open" scope={await readScope(search().searchParams)}>
      The open ones
    </PullsHead>,
  )
  assert.deepEqual(getAllByRole(head, 'link').map(wordsOf), ['Open', 'Times'])
})

test('a product without Google Cloud has no services, tasks or databases to read', async () => {
  assert.deepEqual([await loadServices('app'), await loadTasks('app'), await loadDatabases('app')], [null, null, []])
})

test('without Sentry and Datadog nothing asks them, and the copilot knows that they are not checked', async () => {
  connect(NOW, () => new Response('', { status: 500 }))
  assert.deepEqual([await getErrors(), await getMonitors()], [null, null])
  const health = await serve(<HealthPage {...search()} />)
  assert.doesNotMatch(wordsOf(health), /Sentry|Datadog/)
  assert.deepEqual(getAllByRole(health, 'heading', { level: 2 }).map(wordsOf), ['Health checks'])
  const { now, alert } = await portalData(await readOnCall(), [], 'sentry-1')
  const { openErrorsInSentry, monitorsOfDatadogThatAreNotWell } = JSON.parse(now)
  assert.deepEqual([openErrorsInSentry, monitorsOfDatadogThatAreNotWell], Array(2).fill('Not checked by the portal'))
  assert.match(alert, /noData/)
})

test('a release opened by hand, without backports, asks only for what exists', async () => {
  vi.stubEnv('GITHUB_TOKEN', 'token')
  const asked: Record<string, unknown>[] = []
  answerRoutes({
    graphql: (_: URL, body: Record<string, unknown>) => {
      asked.push(body.variables as Record<string, unknown>)
      return { data: { repository: { pullRequests: { nodes: [] } } } }
    },
    '/workflows/deploy.yml/': { workflow_runs: [] },
  })
  const stage = await loadStage('app')
  assert.deepEqual([stage.state, stage.title], ['idle', 'No release is in progress'])
  assert.equal(asked[0]?.withBackports, false)
})
