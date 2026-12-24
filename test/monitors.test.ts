import assert from 'node:assert/strict'
import { test } from 'vitest'
import { monitorWith, splitMonitor } from '../src/lib/on-call/monitors.ts'
import type { MonitorState, Watched } from '../src/lib/types.ts'
import { ago, failingMonitor, group } from './support/fixtures.ts'

const TITLE = 'The app is slow'
const bad = (part: string | null, state: MonitorState = 'failing', hours = 2): Watched => ({ part, state, since: ago(hours) })

/** Which alert each thing has, as [alert, state, parts]. */
const rows = (watched: Watched[], ...titles: (string | [title: string, recovered: boolean])[]) => {
  const alerts = titles.map((item, index) => {
    const [title, recovered] = typeof item === 'string' ? [item, false] : item
    return group({ key: `datadog-1-${index}`, title, recovered })
  })
  const monitor = monitorWith(failingMonitor({ title: TITLE }), watched)
  return splitMonitor(monitor, [...alerts, group({ key: 'datadog-10-0', title: `${TITLE} on app:b` }), group()]).map((row) => [
    row.alert?.latest.title ?? null,
    row.monitor.state,
    row.monitor.parts,
  ])
}

test('a monitor is as bad as the worst of what it watches, since the first one that is like that', () => {
  const { state, parts, since } = monitorWith(failingMonitor(), [
    bad('app:a', 'warning', 9),
    bad('app:b', 'failing', 3),
    bad('app:c', 'failing', 5),
    { ...bad('app:d'), since: null },
  ])
  assert.deepEqual([state, parts, since], ['failing', ['app:b', 'app:c', 'app:d'], ago(5)])
  assert.equal(monitorWith(failingMonitor(), [{ ...bad(null), since: null }]).since, null)
})

test('each alert only counts for what it names, and what has no alert goes apart', () => {
  const watched = [bad('app:a', 'warning'), bad('app:b')]
  assert.deepEqual(rows(watched, `${TITLE} on app:a`), [
    [`${TITLE} on app:a`, 'warning', ['app:a']],
    [null, 'failing', ['app:b']],
  ])
  assert.deepEqual(rows(watched, `${TITLE} on app:b`, `${TITLE} on app:a`), [
    [`${TITLE} on app:b`, 'failing', ['app:b']],
    [`${TITLE} on app:a`, 'warning', ['app:a']],
  ])
  assert.deepEqual(rows(watched), [[null, 'failing', ['app:b']]])
  // About one that is well by now, or whose name only begins in the same way.
  assert.deepEqual(rows([bad('app:b')], `${TITLE} on app:c`, `${TITLE} on app:b-2`), [[null, 'failing', ['app:b']]])
})

test('what it watches can have several tags, or be only a name inside the title', () => {
  const two = [bad('app:a,region:us'), bad('app:a,region:eu')]
  assert.deepEqual(rows(two, `${TITLE} on region:eu,app:a`), [
    [`${TITLE} on region:eu,app:a`, 'failing', ['app:a,region:eu']],
    [null, 'failing', ['app:a,region:us']],
  ])
  for (const title of ['App keeps restarting: shop-web', 'App (shop-web) is slow', 'Look at "shop-web".']) {
    assert.deepEqual(rows([bad('app:shop-web'), bad('app:shop')], title), [
      [title, 'failing', ['app:shop-web']],
      [null, 'failing', ['app:shop']],
    ])
  }
  // The title says which app it is, so the other words of the name do not count.
  assert.deepEqual(rows([bad('app:slow'), bad('app:web')], `${TITLE} on app:web`), [
    [`${TITLE} on app:web`, 'failing', ['app:web']],
    [null, 'failing', ['app:slow']],
  ])
})

test('an alert with only the name of the monitor is about everything that it watches', () => {
  const watched = [bad('region:us'), bad('region:eu', 'warning')]
  assert.deepEqual(rows(watched, TITLE), [[TITLE, 'failing', ['region:us']]])
  // The name in Slack can be another one, when the monitor also says how it is as a whole.
  assert.deepEqual(rows([...watched, bad(null)], 'The test of the app'), [['The test of the app', 'failing', ['region:us']]])
  assert.deepEqual(rows([bad(null)], 'App A', 'App B'), [
    ['App A', 'failing', []],
    ['App B', 'failing', []],
  ])
})

test('two things that look the same without what is private do not share an alert', () => {
  const title = `${TITLE} on url:…`
  assert.deepEqual(rows([bad('url:…')], title), [[title, 'failing', ['url:…']]])
  assert.deepEqual(rows([bad('url:…'), bad('url:…')], title), [[null, 'failing', ['url:…', 'url:…']]])
})

test('an alert that recovered only counts for what has no open one', () => {
  const watched = [bad('app:a'), bad('app:b')]
  assert.deepEqual(rows(watched, [`${TITLE} on app:a`, true]), [
    [`${TITLE} on app:a`, 'failing', ['app:a']],
    [null, 'failing', ['app:b']],
  ])
  assert.deepEqual(rows(watched, [TITLE, true], `${TITLE} on app:a`), [
    [`${TITLE} on app:a`, 'failing', ['app:a']],
    [TITLE, 'failing', ['app:b']],
  ])
  assert.deepEqual(rows([bad(null)], ['App A', true], ['App B', true]), [['App A', 'failing', []]])
})
