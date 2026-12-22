// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import assert from 'node:assert/strict'
import { afterEach, test, vi } from 'vitest'
import { refreshPage } from '../src/app/actions.ts'
import { AutoRefresh, RefreshForm, TipLayer } from '../src/components/live.tsx'

vi.mock('../src/app/actions.ts', () => ({ refreshPage: vi.fn() }))
const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  router.refresh.mockClear()
})

test('a page brings itself up to date every 30 seconds, only while somebody looks at it', () => {
  vi.useFakeTimers()
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const { unmount } = render(<AutoRefresh />)
  vi.advanceTimersByTime(60_000)
  assert.equal(router.refresh.mock.calls.length, 2)
  visible.mockReturnValue('hidden')
  vi.advanceTimersByTime(60_000)
  assert.equal(router.refresh.mock.calls.length, 2)
  visible.mockReturnValue('visible')
  fireEvent(document, new Event('visibilitychange'))
  assert.equal(router.refresh.mock.calls.length, 3)
  unmount()
  vi.advanceTimersByTime(60_000)
  fireEvent(document, new Event('visibilitychange'))
  assert.equal(router.refresh.mock.calls.length, 3)
})

test('the refresh button asks for its own page, and waits', async () => {
  let finish = () => {}
  vi.mocked(refreshPage).mockImplementation(() => new Promise((resolve) => (finish = resolve)))
  render(<RefreshForm scope="health" />)
  const button = () => screen.getByRole<HTMLButtonElement>('button')
  await act(async () => button().click())
  assert.deepEqual([button().textContent, button().disabled], ['Refreshing', true])
  assert.equal(vi.mocked(refreshPage).mock.calls[0]?.[0].get('scope'), 'health')
  await act(async () => finish())
  assert.deepEqual([button().textContent, button().disabled], ['Refresh', false])
})

const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height }) as DOMRect

test('any mark shows its tip on hover or focus, inside the window, until one leaves', () => {
  const { unmount } = render(
    <>
      <button data-tip="3 errors" data-tip-label="10:00">
        <i>mark</i>
      </button>
      <button data-tip="Bare">bare</button>
      <TipLayer />
    </>,
  )
  const mark = screen.getByText('mark')
  const tip = () => screen.queryByRole('tooltip')
  const place = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')

  place.mockImplementation(function (this: HTMLElement) {
    return this.className === 'tip' ? box(0, 0, 100, 40) : box(500, 300, 20, 10)
  })
  fireEvent.pointerOver(mark)
  assert.equal(tip()?.textContent, '3 errors10:00')
  assert.deepEqual([tip()?.style.left, tip()?.style.top, tip()?.style.opacity], ['460px', '252px', '1'])
  fireEvent.pointerOver(document)
  assert.ok(!tip())

  place.mockImplementation(function (this: HTMLElement) {
    return this.className === 'tip' ? box(0, 0, 100, 40) : box(0, 10, 20, 10)
  })
  fireEvent.focusIn(screen.getByText('bare'))
  assert.equal(tip()?.textContent, 'Bare')
  assert.deepEqual([tip()?.style.left, tip()?.style.top], ['8px', '38px'])

  fireEvent.keyDown(document, { key: 'a' })
  assert.ok(tip())
  for (const leave of [
    () => fireEvent.keyDown(document, { key: 'Escape' }),
    () => fireEvent.focusOut(mark),
    () => fireEvent.scroll(document),
    () => fireEvent.pointerOver(document.body),
  ]) {
    fireEvent.pointerOver(mark)
    assert.ok(tip())
    leave()
    assert.ok(!tip())
  }
  unmount()
  fireEvent.pointerOver(document.body)
})
