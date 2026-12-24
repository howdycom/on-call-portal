// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, test, vi } from 'vitest'
import ErrorPage from '../src/app/error.tsx'
import RootLayout from '../src/app/layout.tsx'
import Loading from '../src/app/loading.tsx'
import NotFound from '../src/app/not-found.tsx'
import TimesLoading from '../src/app/pulls/times/loading.tsx'
import { Nav, ProductSwitch } from '../src/components/nav.tsx'
import { PageSkeleton } from '../src/components/skeleton.tsx'

vi.mock('../src/app/actions.ts', () => ({ refreshPage: vi.fn() }))
const address = vi.hoisted(() => ({ path: '/', search: new URLSearchParams() }))
vi.mock('next/navigation', () => ({
  usePathname: () => address.path,
  useSearchParams: () => address.search,
  useRouter: () => ({ refresh: vi.fn() }),
}))
afterEach(cleanup)

const products = [
  { id: 'shop' as const, name: 'Shop' },
  { id: 'studio' as const, name: 'Studio' },
]
const show = (path: string, search = '') => {
  cleanup()
  address.path = path
  address.search = new URLSearchParams(search)
  render(
    <>
      <Nav />
      <ProductSwitch products={products} />
    </>,
  )
}
const link = (name: string) => screen.getByRole('link', { name })
const marked = (name: string) => link(name).getAttribute('aria-current')

test('every page has the menu, the way to its content and the page itself', () => {
  address.path = '/'
  document.body.innerHTML = renderToStaticMarkup(
    <RootLayout>
      <p>The page</p>
    </RootLayout>,
  )
  assert.equal(link('Skip to content').getAttribute('href'), '#content')
  assert.equal(screen.getByRole('main').textContent, 'The page')
  assert.ok(link('Finder'))
  document.body.innerHTML = ''
})

test('with a key, every page has the copilot next to it', () => {
  address.path = '/'
  const page = () =>
    renderToStaticMarkup(
      <RootLayout>
        <p>The page</p>
      </RootLayout>,
    )
  assert.doesNotMatch(page(), /copilot/)
  vi.stubEnv('ANTHROPIC_API_KEY', 'a-key')
  document.body.innerHTML = page()
  assert.equal(screen.getByRole('main').textContent, 'The page')
  assert.ok(screen.getByRole('button', { name: 'Ask the copilot' }))
  assert.doesNotMatch(document.body.innerHTML, /a-key/)
  document.body.innerHTML = ''
})

test('the menu marks where one is, and keeps the product that was chosen', () => {
  show('/releases', 'product=studio&pr=12')
  assert.deepEqual([marked('Releases'), marked('Home'), marked('Health')], ['page', null, null])
  assert.equal(link('Health').getAttribute('href'), '/health?product=studio')
  assert.deepEqual([marked('Studio'), marked('Shop'), marked('All')], ['true', null, null])
  assert.equal(link('Shop').getAttribute('href'), '/releases?product=shop&pr=12')
  assert.equal(link('All').getAttribute('href'), '/releases?pr=12')

  show('/')
  assert.deepEqual([marked('Home'), marked('All')], ['page', 'true'])
  assert.deepEqual([link('Health').getAttribute('href'), link('All').getAttribute('href')], ['/health', '/'])
})

test('the pages about pull requests are one place in the menu', () => {
  show('/pulls/repairs', 'product=shop')
  assert.equal(marked('Pull requests'), 'page')
  assert.equal(link('Studio').getAttribute('href'), '/pulls/repairs?product=studio')
})

test('on call is the same for all products, so there is nothing to choose', () => {
  show('/on-call/guide')
  assert.equal(marked('On call'), 'page')
  assert.ok(!screen.queryByRole('navigation', { name: 'Product' }))
})

test('a page that fails can be tried again, and one that does not exist leads home', async () => {
  const reset = vi.fn()
  render(<ErrorPage reset={reset} />)
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  assert.equal(reset.mock.calls.length, 1)
  render(<NotFound />)
  assert.equal(link('Go to Home').getAttribute('href'), '/')
})

test('while a page loads it says so, and says when it can take long', () => {
  render(<Loading />)
  assert.match(screen.getByRole('status').textContent ?? '', /^Loading$/)
  cleanup()
  render(<TimesLoading />)
  assert.match(screen.getByRole('status').textContent ?? '', /can take about a minute/)
  cleanup()
  render(<PageSkeleton />)
  assert.equal(document.querySelectorAll('.skeleton.section').length, 2)
})
