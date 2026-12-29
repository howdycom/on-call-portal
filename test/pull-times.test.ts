import assert from 'node:assert/strict'
import { test } from 'vitest'
import { approvedOf, groupsOf, longestOf, recentOnes, timesOf, type Step } from '../src/lib/pull-times.ts'
import type { Todo } from '../src/lib/types.ts'
import { ago, mergedPull, NOW, openPull, release } from './support/fixtures.ts'

const DAY = 24
/** One release for each day of the last weeks. Its code is cut an hour before it ends. */
const releases = Array.from({ length: 70 }, (_, day) =>
  release({ id: `day ${day}`, codeCutAt: ago(day * DAY + 1), finishedAt: ago(day * DAY) }),
)

/** Some that reached production a number of days ago, some hours after they were approved. The release was the last hour. */
const several = (count: number, days: number, hours: number) =>
  Array.from({ length: count }, (_, index) => {
    const approvedAt = ago(days * DAY + hours)
    return mergedPull({
      number: days * 100 + index,
      readyAt: approvedAt,
      firstApprovedAt: approvedAt,
      approvedAt,
      mergedAt: ago(days * DAY + 1),
    })
  })

test('the hours of the changes are cut by what they were waiting for', () => {
  const twice = mergedPull({ readyAt: ago(30), firstApprovedAt: ago(20), approvedAt: ago(8), mergedAt: ago(6) })
  const once = mergedPull({ readyAt: ago(8), firstApprovedAt: ago(8), approvedAt: ago(8), mergedAt: ago(5) })
  const times = timesOf([twice, once], [release({ codeCutAt: ago(2000), finishedAt: ago(1999) }), release()], NOW)
  assert.deepEqual(times?.total, { median: 15, p90: 26, count: 2 })
  assert.deepEqual([times?.before, times?.change], [null, null])
  assert.deepEqual(times?.steps, [
    { name: 'First approval', median: 5, before: null, longestIn: 0 },
    { name: 'Another approval', median: 6, before: null, longestIn: 1 },
    { name: 'Merge', median: 2.5, before: null, longestIn: 1 },
    { name: 'Release', median: 1.5, before: null, longestIn: 0 },
  ])
})

test('a change by a bot, without an approval, or that is not known to be in production, does not count', () => {
  const pulls = [
    mergedPull({ bot: true }),
    mergedPull({ firstApprovedAt: null, approvedAt: null }),
    mergedPull({ approvedAt: null }),
    mergedPull({ mergedAt: ago(0.5) }),
  ]
  assert.equal(timesOf(pulls, releases, NOW), null)
  assert.equal(timesOf([mergedPull()], [], NOW), null)
  assert.equal(timesOf(several(3, 20, 5), releases, NOW), null)
})

test('an approval before it was ready or after the merge takes no time from the other steps', () => {
  const draft = mergedPull({ readyAt: ago(10), firstApprovedAt: ago(12), approvedAt: ago(5), mergedAt: ago(6) })
  const times = timesOf([draft], [release({ codeCutAt: ago(2000), finishedAt: ago(1999) }), release()], NOW)
  assert.deepEqual(times?.steps.map(({ median }) => median), [0, 4, 0, 2])
})

test('only what people had merged in the last two weeks is recent', () => {
  const pulls = [mergedPull(), mergedPull({ number: 11, bot: true }), mergedPull({ number: 12, mergedAt: ago(14 * DAY) })]
  assert.deepEqual(recentOnes(pulls, NOW).map(({ number }) => number), [10])
})

test('a change counts in the week when it reached production, and a week with few has no median', () => {
  // It was merged in the week before the last one, and waited for its release until this one.
  const late = mergedPull({ readyAt: ago(9 * DAY), firstApprovedAt: ago(9 * DAY), approvedAt: ago(9 * DAY), mergedAt: ago(8 * DAY) })
  const only = [release({ codeCutAt: ago(2000), finishedAt: ago(1999) }), release({ codeCutAt: ago(DAY), finishedAt: ago(DAY) })]
  assert.deepEqual(timesOf([late], only, NOW)?.weeks.map(({ changes }) => changes), [0, 0, 0, 0, 0, 0, 0, 1])

  const weeks = timesOf([...several(5, 0, 3), ...several(4, 7, 9)], releases, NOW)?.weeks
  assert.equal(weeks?.length, 8)
  assert.deepEqual(weeks?.[0], { from: '2026-10-28', to: '2026-11-03', changes: 0, median: null })
  assert.deepEqual(weeks?.slice(-2), [
    { from: '2026-12-09', to: '2026-12-15', changes: 4, median: null },
    { from: '2026-12-16', to: '2026-12-22', changes: 5, median: 3 },
  ])
})

test('it is slower or faster only when the change is big and there are enough to tell', () => {
  const change = (now: number, before: number, count = 20) =>
    timesOf([...several(count, 1, now), ...several(20, 20, before)], releases, NOW)?.change
  assert.equal(change(6, 2), 'slower')
  assert.equal(change(2, 6), 'faster')
  assert.equal(change(5, 4), 'same')
  assert.equal(change(6, 2, 19), null)
  assert.equal(timesOf(several(20, 1, 2), releases, NOW)?.change, null)
  // Three times as long, but only some minutes.
  const quick = (days: number, hours: number) => several(20, days, hours).map((pull) => ({ ...pull, mergedAt: ago(days * DAY) }))
  const atOnce = releases.map((one) => ({ ...one, codeCutAt: one.finishedAt as string }))
  assert.equal(timesOf([...quick(1, 0.15), ...quick(20, 0.05)], atOnce, NOW)?.change, 'same')
  const steps = timesOf([...several(20, 1, 6), ...several(20, 20, 2)], releases, NOW)?.steps
  assert.deepEqual(steps?.map(({ median, before }) => [median, before]), [[0, 0], [0, 0], [5, 1], [1, 1]])
})

test('what most changes wait for goes alone, or with another step that is close', () => {
  const steps = (...counts: number[]) => counts.map((longestIn, index): Step => ({ name: 'Merge', median: index, before: null, longestIn }))
  const longest = (...counts: number[]) => longestOf(steps(...counts)).map(({ longestIn }) => longestIn)
  assert.deepEqual(longest(6, 15, 10, 85), [85])
  assert.deepEqual(longest(9, 15, 53, 67), [67, 53])
})

test('what was approved over a day ago goes by what to do, with the biggest group first and the merge queue last', () => {
  const waits = (number: number, hours: number, todo: Todo, over = {}) =>
    openPull({ number, approved: { at: ago(hours), todo, why: 'Its reason' }, ...over })
  const { total, stuck } = approvedOf(
    [
      waits(1, 30, 'conflict'),
      waits(2, 90, 'checks'),
      waits(3, 24, 'checks'),
      waits(4, 23, 'merge'),
      waits(5, 200, 'checks', { bot: true }),
      openPull({ number: 6 }),
      ...[7, 8, 9].map((number) => waits(number, 60, 'queued')),
    ],
    NOW,
  )
  assert.equal(total, 7)
  assert.deepEqual(stuck.map(({ number }) => number), [2, 7, 8, 9, 1, 3])
  assert.deepEqual(groupsOf(stuck).map(({ todo, pulls }) => [todo, pulls.map(({ number }) => number)]), [
    ['checks', [2, 3]],
    ['conflict', [1]],
    ['queued', [7, 8, 9]],
  ])
  assert.deepEqual(groupsOf([]), [])
})
