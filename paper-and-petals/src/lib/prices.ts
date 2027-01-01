import { useAppStore } from '../store/app'
import type { Collection } from '../data/shop'

/** Never let a malformed price take a screen down: show it or show a dash. */
const money = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(2) : '—')

/**
 * How to write a collection's price: the App Store's own, in the shopper's
 * currency, or the catalogue's dollar price until that loads (and where there's
 * no store, or Apple hasn't approved the product yet).
 */
export function useCollectionPrice(): (c: Collection) => string {
  const storePrices = useAppStore((s) => s.storePrices)
  return (c) => storePrices[c.id]?.label ?? `$${money(c.price)}`
}
