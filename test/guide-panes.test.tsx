// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test, vi } from 'vitest'
import { GuidePanes, type TopicGroup } from '../src/components/guide-panes.tsx'

const address = vi.hoisted(() => ({ search: new URLSearchParams() }))
vi.mock('next/navigation', () => ({ useSearchParams: () => address.search }))

const groups: TopicGroup[] = [
  { id: 'start', topics: [{ id: 'one', title: 'One', body: <p>Body of one</p> }] },
  { id: 'more', title: 'More', topics: [{ id: 'two', title: 'Two', urgent: true, body: <p>Body of two</p> }] },
]
const scroll = vi.fn()

beforeEach(() => {
  scroll.mockClear()
  Element.prototype.scrollIntoView = scroll
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => run())
})
afterEach(cleanup)

const show = (topic = '', phone = false) => {
  address.search = new URLSearchParams(topic ? { topic } : {})
  vi.stubGlobal('matchMedia', () => ({ matches: phone }))
  return render(<GuidePanes groups={groups} />)
}

test('the first topic is open until one is chosen, and an unknown one counts as none', () => {
  for (const topic of ['', 'unknown']) {
    const { container } = show(topic)
    assert.ok(screen.getByText('Body of one'))
    assert.ok(!container.querySelector('.panes-chosen'))
    cleanup()
  }
  const { container } = show('two')
  assert.ok(screen.getByText('Body of two'))
  assert.ok(container.querySelector('.panes-chosen'))
  assert.equal(screen.getByRole('link', { name: /Two.*urgent/ }).getAttribute('aria-current'), 'true')
})

test('choosing a topic changes the address without asking the server', () => {
  const push = vi.spyOn(window.history, 'pushState')
  show()
  fireEvent.click(screen.getByRole('link', { name: /Two/ }))
  assert.equal(push.mock.calls[0]?.[2], '/on-call/guide?topic=two')
  assert.equal(scroll.mock.calls.length, 0)
  fireEvent.click(screen.getByRole('link', { name: 'All topics' }))
  assert.equal(push.mock.calls[1]?.[2], '/on-call/guide')
})

test('on a phone the topic comes into view', () => {
  show('two', true)
  fireEvent.click(screen.getByRole('link', { name: 'One' }))
  assert.deepEqual(scroll.mock.calls, [[{ block: 'start' }]])
})

test('opening a topic in another tab is left to the browser', () => {
  const push = vi.spyOn(window.history, 'pushState')
  show()
  const link = screen.getByRole('link', { name: /Two/ })
  // Stops jsdom from following the link, after the portal had its chance.
  document.addEventListener('click', (event) => event.preventDefault())
  for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) fireEvent(link, createEvent.click(link, { [key]: true }))
  assert.equal(push.mock.calls.length, 0)
})

test('without topics there is nothing to show', () => {
  address.search = new URLSearchParams()
  assert.equal(render(<GuidePanes groups={[]} />).container.innerHTML, '')
})
