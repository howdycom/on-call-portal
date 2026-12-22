import assert from 'node:assert/strict'
import { test } from 'vitest'
import { freshness, readScope } from '../src/lib/scope.ts'

test('the address says which product to show, and anything else shows them all', async () => {
  const one = await readScope(Promise.resolve({ product: 'studio' }))
  assert.deepEqual([one.selected, one.products.map(({ id }) => id), one.query], ['studio', ['studio'], '?product=studio'])
  for (const product of [undefined, 'other', ['shop', 'studio']]) {
    const all = await readScope(Promise.resolve({ product }))
    assert.deepEqual([all.selected, all.products.length, all.query], [null, 3, ''])
  }
})

test('a page is as old as its oldest part, and says once why a part is old', () => {
  const good = { state: 'ok', data: 1 } as const
  assert.deepEqual(
    freshness([
      { ...good, at: 30 },
      { ...good, at: 20, refreshError: 'No access' },
      { ...good, at: 25, refreshError: 'No access' },
      { state: 'error', error: 'Down', at: 10 },
    ]),
    { at: 20, read: true, stale: ['No access'] },
  )
  assert.deepEqual(freshness([{ state: 'error', error: 'Down', at: 10 }]), { at: 10, read: false, stale: [] })
})
