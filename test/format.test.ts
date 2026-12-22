import assert from 'node:assert/strict'
import { test } from 'vitest'
import { describeSchedule, formatAgo, formatDay, formatDuration } from '../src/lib/format.ts'
import { ago, HOUR, NOW } from './support/fixtures.ts'

test('ages and durations use the unit that reads best', () => {
  assert.deepEqual(
    [0, 0.5, 5, 47, 72].map((hours) => formatAgo(ago(hours), NOW)),
    ['just now', '30 min ago', '5 h ago', '47 h ago', '3 days ago'],
  )
  assert.deepEqual(
    [0.001, 0.5, 2, 2.5, 20, 60, 480].map(formatDuration),
    ['under 1 min', '30 min', '2 h', '2.5 h', '20 h', '2.5 days', '20 days'],
  )
  assert.equal(formatDay(NOW + 14 * HOUR), '23 Dec')
})

test('a schedule reads in plain words, and stays as it is when it cannot', () => {
  const read = (schedule: string, zone: string | null = null) => describeSchedule(schedule, zone, NOW)
  assert.deepEqual(
    ['* * * * *', '*/1 * * * *', '*/5 * * * 1-5', '7 * * * 1', '0,30 * * * *', '0 */6 * * *'].map((item) => read(item)),
    ['Every minute', 'Every minute', 'Every 5 min on weekdays', 'Every hour on Mondays', '2 times an hour', 'Every 6 h'],
  )
  assert.deepEqual(
    ['30 9 * * *', '0 9,18 * * 1-5', '0 9 * * 7', '5 1,2,3 * * *'].map((item) => read(item)),
    ['Daily at 09:30', 'Weekdays at 09:00 and 18:00', 'Sundays at 09:00', 'Daily at 01:05, 02:05 and 03:05'],
  )
  assert.equal(read('0 1 * * 1', 'UTC'), 'Sundays at 22:00')
  const untold = ['0 9 1 * *', '0 9 * 1 *', '0 9 * * 1,3', '0-5 9 * * *', '0,30 */2 * * *', '']
  assert.deepEqual(untold.map((item) => read(item)), untold)
  assert.equal(read('0 1 * * 1-5', 'UTC'), '0 1 * * 1-5')
  assert.equal(read('0 1,12 * * 2', 'UTC'), '0 1,12 * * 2')
})
