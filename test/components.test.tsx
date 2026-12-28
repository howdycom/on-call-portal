// @vitest-environment jsdom
import assert from 'node:assert/strict'
import { test, vi } from 'vitest'
import { CareBadge } from '../src/components/alerts.tsx'
import { hourCeiling } from '../src/components/charts.tsx'
import { FindingList } from '../src/components/findings.tsx'
import { GuideLinks, Holder } from '../src/components/on-call.tsx'
import { finding, NOW, ok, team } from './support/fixtures.ts'
import { serve, wordsOf } from './support/pages.tsx'

vi.mock('../src/lib/data.ts')
vi.mock('../src/lib/on-call/store.ts')
vi.mock('../src/lib/on-call/session.ts')

test('each alert says who is on it, and names them only when it is somebody else', async () => {
  const told = async (state: 'onIt' | 'done' | 'waiting' | 'other', who: string | null) =>
    wordsOf(await serve(<CareBadge care={{ state, who }} responsible="Ana Paz" />))
  assert.equal(await told('onIt', 'Ana Paz'), 'On it')
  assert.equal(await told('onIt', 'Beto Ruiz'), 'Beto Ruiz is on it')
  assert.equal(await told('onIt', null), 'On it')
  assert.equal(await told('done', null), 'Closed in Slack')
  assert.equal(await told('waiting', null), 'Not taken yet')
  assert.equal(await told('other', null), 'Somebody else is looking')
})

test('a job without anybody says so', async () => {
  assert.equal(wordsOf(await serve(<Holder person={null} slot="backup" />)), 'NobodyBackup')
})

test('a problem without a place to open has no link', async () => {
  const page = await serve(<FindingList findings={[finding({ url: null })]} state={team()} slack={ok([])} now={NOW} />)
  assert.equal(page.querySelectorAll('.finding > a').length, 0)
  assert.match(wordsOf(page), /Ana PazOn call/)
})

test('a chart of hours has a round top, also above what is expected', () => {
  assert.deepEqual([0, 0.3, 9, 24, 501].map(hourCeiling), [0.25, 0.5, 12, 24, 501])
})

test('a topic without links leaves no empty space for them', async () => {
  assert.equal((await serve(<GuideLinks links={[]} />)).innerHTML, '')
})
