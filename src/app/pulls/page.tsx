import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { MergeQueues } from '../../components/merge-queue.tsx'
import { hasQueue, PullsHead } from '../../components/pulls.tsx'
import { PRODUCTS } from '../../lib/config.ts'
import { list } from '../../lib/format.ts'
import { readScope, type SearchParams } from '../../lib/scope.ts'

export const metadata: Metadata = { title: 'Pull requests' }

export default async function QueuePage({ searchParams }: { searchParams: SearchParams }) {
  const scope = await readScope(searchParams)
  if (!PRODUCTS.some(hasQueue)) redirect(`/pulls/open${scope.query}`)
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
              <Link href={`/pulls/open${scope.query}`} className="link">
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
