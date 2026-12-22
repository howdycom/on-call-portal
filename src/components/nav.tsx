'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import type { ProductId } from '../lib/types.ts'

const PAGES = [
  { href: '/', label: 'Home' },
  { href: '/on-call', label: 'On call' },
  { href: '/releases', label: 'Releases' },
  { href: '/health', label: 'Health' },
  { href: '/pulls', label: 'Pull requests' },
]

/** Pages where every product shares the same answer, so there is nothing to filter. */
const SAME_FOR_ALL = '/on-call'

const isIn = (pathname: string, page: string) => pathname === page || (page !== '/' && pathname.startsWith(`${page}/`))

export function Nav() {
  const pathname = usePathname()
  const product = useSearchParams().get('product')
  return (
    <nav className="nav" aria-label="Pages">
      {PAGES.map((page) => (
        <Link
          key={page.href}
          href={product ? `${page.href}?product=${encodeURIComponent(product)}` : page.href}
          aria-current={isIn(pathname, page.href) ? 'page' : undefined}
        >
          {page.label}
        </Link>
      ))}
    </nav>
  )
}

export function ProductSwitch({ products }: { products: { id: ProductId; name: string }[] }) {
  const pathname = usePathname()
  const search = useSearchParams()
  const selected = search.get('product')
  const hrefFor = (id: ProductId | null) => {
    const next = new URLSearchParams(search)
    if (id) next.set('product', id)
    else next.delete('product')
    return next.size > 0 ? `${pathname}?${next}` : pathname
  }
  const known = products.some((product) => product.id === selected)
  if (isIn(pathname, SAME_FOR_ALL)) return null
  return (
    <nav className="segments" aria-label="Product">
      <Link href={hrefFor(null)} scroll={false} aria-current={known ? undefined : 'true'}>
        All
      </Link>
      {products.map((product) => (
        <Link
          key={product.id}
          href={hrefFor(product.id)}
          scroll={false}
          aria-current={product.id === selected ? 'true' : undefined}
        >
          {product.name}
        </Link>
      ))}
    </nav>
  )
}
