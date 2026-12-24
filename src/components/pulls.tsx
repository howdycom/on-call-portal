import Link from 'next/link'
import { Suspense, type ReactNode } from 'react'
import { PRODUCTS, type ProductConfig } from '../lib/config.ts'
import { formatNumber } from '../lib/format.ts'
import type { ProductScope } from '../lib/scope.ts'
import { getRepairs } from '../lib/sources/repairs.ts'
import type { QueuedPull } from '../lib/types.ts'
import { Out } from './ui.tsx'

export const hasQueue = (product: ProductConfig) => product.mergeQueue !== null
export const hasRepairs = (product: ProductConfig) => Boolean(product.mergeQueue?.repairs)

const VIEWS = [
  { id: 'queue', href: '/pulls', label: 'Queue', shown: PRODUCTS.some(hasQueue) },
  { id: 'repairs', href: '/pulls/repairs', label: 'Repairs', shown: PRODUCTS.some(hasRepairs) },
  { id: 'open', href: '/pulls/open', label: 'Open', shown: true },
  { id: 'times', href: '/pulls/times', label: 'Times', shown: true },
] as const

/** The way to the open ones, with the filters that are given. */
export function openHref(filters: Record<string, unknown>): string {
  const query = new URLSearchParams()
  for (const name of ['product', 'waiting', 'all']) {
    const value = filters[name]
    if (typeof value === 'string') query.set(name, value)
  }
  return query.size > 0 ? `/pulls/open?${query}` : '/pulls/open'
}

/** How many repaired ones wait for a person. What could not be read is told in its own page. */
async function Waiting({ products }: { products: ProductConfig[] }) {
  const repairs = await Promise.all(products.map(({ id }) => getRepairs(id)))
  const count = repairs.reduce((sum, snapshot) => sum + (snapshot?.state === 'ok' ? snapshot.data.waiting.length : 0), 0)
  return count > 0 ? (
    <span>
      {formatNumber(count)}
      <span className="sr-only"> waiting for a person</span>
    </span>
  ) : null
}

/** The title of the pages about pull requests, and the way from one to another. */
export function PullsHead({
  current,
  scope: { products, query },
  children,
}: {
  current: (typeof VIEWS)[number]['id']
  scope: ProductScope
  children: ReactNode
}) {
  return (
    <div className="page-head">
      <div className="page-title">
        <h1>Pull requests</h1>
        <p>{children}</p>
      </div>
      <nav className="segments" aria-label="Pull requests">
        {VIEWS.filter(({ shown }) => shown).map(({ id, href, label }) => (
          <Link key={id} href={`${href}${query}`} aria-current={id === current ? 'page' : undefined}>
            {label}
            {id === 'repairs' ? (
              <>
                {' '}
                <Suspense fallback={null}>
                  <Waiting products={products} />
                </Suspense>
              </>
            ) : null}
          </Link>
        ))}
      </nav>
    </div>
  )
}

/** A pull request in a card, with what there is to say about it. */
export function Pull({ pull, product, children }: { pull: Omit<QueuedPull, 'reason'>; product?: string; children: ReactNode }) {
  return (
    <div className="queue-pull">
      <Out href={pull.url}>{pull.title}</Out>
      <p className="sub">
        {product ? `${product} ` : ''}#{pull.number}
        {pull.author ? `, by ${pull.author}` : ''}. {children}
      </p>
    </div>
  )
}
