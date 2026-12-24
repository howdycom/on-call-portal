import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { MergeQueues } from '../../components/merge-queue.tsx'
import { hasQueue, openHref, PullsHead } from '../../components/pulls.tsx'
import { PRODUCTS } from '../../lib/config.ts'
import { list } from '../../lib/format.ts'
import { readScope, type SearchParams } from '../../lib/scope.ts'

export const metadata: Metadata = { title: 'Pull requests' }

export default async function QueuePage({ searchParams }: { searchParams: SearchParams }) {
  const scope = await readScope(searchParams)
  const params = await searchParams
  // The list of open ones was here before it had its own tab, so the links to it that somebody kept have its filters.
  if (params.waiting || params.all || !PRODUCTS.some(hasQueue)) redirect(openHref({ ...params, product: scope.selected }))
  return (
    <>
      <PullsHead current="queue" scope={scope}>
        Which one has the turn to merge, and what goes in next.
      </PullsHead>
      {scope.products.some(hasQueue) ? (
        <MergeQueues products={scope.products} now={Date.now()} />
      ) : (
        <div className="notice">
          <div>
            <strong>{list(scope.products.map(({ name }) => name))} has no merge queue</strong>
            <p>
              See its{' '}
              <Link href={openHref({ product: scope.selected })} className="link">
                open pull requests
              </Link>
              .
            </p>
          </div>
        </div>
      )}
    </>
  )
}
