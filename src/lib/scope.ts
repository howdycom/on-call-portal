import { isProductId, PRODUCTS, type ProductConfig } from './config.ts'
import type { ProductId, Snapshot } from './types.ts'

export type SearchParams = Promise<Record<string, string | string[] | undefined>>

export interface ProductScope {
  selected: ProductId | null
  products: ProductConfig[]
  query: string
}

export async function readScope(searchParams: SearchParams): Promise<ProductScope> {
  const { product } = await searchParams
  if (!isProductId(product)) return { selected: null, products: PRODUCTS, query: '' }
  return { selected: product, products: PRODUCTS.filter((item) => item.id === product), query: `?product=${product}` }
}

export interface Freshness {
  at: number
  read: boolean
  stale: string[]
}

/** How old the oldest part of a page is, and why any of it could not be brought up to date. */
export function freshness(snapshots: Snapshot<unknown>[]): Freshness {
  const good = snapshots.filter((snapshot) => snapshot.state === 'ok')
  return {
    at: Math.min(...(good.length > 0 ? good : snapshots).map((snapshot) => snapshot.at)),
    read: good.length > 0,
    stale: [...new Set(good.flatMap((snapshot) => snapshot.refreshError ?? []))],
  }
}
