import { Platform } from 'react-native'
import { logCollectionPurchase, logStudioPurchase, logTrialOutcome } from './metaAds'
import { loadPrefs } from './storage'

// react-native-purchases requires a native build; stub gracefully for web/Expo Go
let Purchases: any = null
try { Purchases = require('react-native-purchases').default } catch {}

// RevenueCat *public* SDK keys — designed to be embedded in the client, so it's
// safe to ship these defaults. A .env value (EXPO_PUBLIC_REVENUECAT_*) overrides.
const IOS_KEY = process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY || 'appl_cKqXLjtIJBZjnZQTfjuqsJiXSbL'
const ANDROID_KEY = process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY || ''

/** RevenueCat entitlement that grants the full living catalogue. */
export const STUDIO_ENTITLEMENT = 'studio'

const COLLECTION_PREFIX = 'com.paperandpetals.collection.'
/**
 * Product-id series. App Store identifiers can NEVER be reused — not even after
 * deleting the product — so when the catalogue is wiped and rebuilt, the new
 * products need fresh ids. Bumping this (r2 → r3) changes every derived id at
 * once; ids from earlier series still map back on read, so restores keep working.
 * Keep in step with PP_PRODUCT_SERIES in studio/pipeline/ingest.mjs.
 */
const COLLECTION_SERIES = 'r2'
// Legacy one-time per-item products, kept only so existing buyers are grandfathered.
const LEGACY_PACK_PREFIX = 'com.paperandpetals.pack.'

// Google Play (and App Store) product identifiers must be [a-z0-9._]; Sanity
// collection ids are kebab-case (e.g. "col-spring"), so hyphens are swapped for
// underscores in the product id and swapped back when we read a purchase.
// Collection ids never contain underscores, so this round-trips cleanly, and
// the reverse also accepts any older hyphenated product ids unchanged.
function collectionProductId(collectionId: string): string {
  return `${COLLECTION_PREFIX}${COLLECTION_SERIES}.${collectionId.replace(/-/g, '_')}`
}

/** The product set on the collection in Sanity, else the one its id implies. */
function storeProductId(collectionId: string, explicitProductId?: string): string {
  return explicitProductId?.trim() || collectionProductId(collectionId)
}

export type StudioPlan = 'monthly' | 'annual'

export interface Entitlements {
  /** Active Studio subscription. */
  studio: boolean
  /** Ids of one-time collections the account owns. */
  ownedCollectionIds: string[]
  /** Ids of items bought under the old per-item model (grandfathered). */
  legacyOwnedItemIds: string[]
}

export function initRevenueCat() {
  if (!Purchases) return
  const apiKey = Platform.OS === 'ios' ? IOS_KEY : ANDROID_KEY
  if (!apiKey) return
  try {
    Purchases.configure({ apiKey })
  } catch (e) {
    console.warn('RevenueCat init failed', e)
    return
  }
  // Apple Ads attribution: hands RevenueCat Apple's AdServices token, so trials
  // and purchases show up against the Apple Ads campaign and keyword that
  // brought each person in (RevenueCat → Integrations → Apple Search Ads).
  // AdServices is Apple's privacy-preserving attribution: no tracking
  // permission prompt, nothing collected across other apps.
  if (Platform.OS === 'ios') {
    Promise.resolve(Purchases.enableAdServicesAttributionTokenCollection?.()).catch(() => {})
  }
}

/**
 * Attach the person's details to their RevenueCat profile. This is the win-back
 * source of truth: `$email`/`$displayName` power targeted campaigns, and the
 * marketing_consent attribute records whether they opted in. Safe to call when
 * the SDK is unavailable (web / Expo Go) — it just no-ops.
 */
export function setSubscriberInfo(info: { email?: string; name?: string; marketingConsent?: boolean }) {
  if (!Purchases) return
  try {
    if (info.email) Purchases.setEmail(info.email)
    if (info.name) Purchases.setDisplayName(info.name)
    Purchases.setAttributes({
      marketing_consent: info.marketingConsent ? 'true' : 'false',
      signup_source: 'welcome',
    })
  } catch (e) {
    console.warn('RevenueCat attribute set failed', e)
  }
}

/** Map a product identifier back to a collection id (underscores → hyphens). */
function collectionIdFromProduct(productId: string): string | null {
  if (!productId.startsWith(COLLECTION_PREFIX)) return null
  const rest = productId.slice(COLLECTION_PREFIX.length)
  // Tolerate an optional series segment ("r2.", "r3.", …) so a purchase from any
  // series — or a pre-series id — still resolves to its collection on restore.
  const series = rest.match(/^r\d+\.(.+)$/)
  return (series ? series[1] : rest).replace(/_/g, '-')
}

/** Map a legacy product identifier back to the item id. */
function legacyItemIdFromProduct(productId: string): string | null {
  return productId.startsWith(LEGACY_PACK_PREFIX) ? productId.slice(LEGACY_PACK_PREFIX.length) : null
}

function entitlementsFromInfo(info: any): Entitlements {
  const studio = !!info?.entitlements?.active?.[STUDIO_ENTITLEMENT]
  const txns = info?.nonSubscriptionTransactions ?? []
  const ownedCollectionIds = txns
    .map((t: any) => collectionIdFromProduct(t.productIdentifier))
    .filter((id: string | null): id is string => !!id)
  // Grandfather: old per-item purchases stay unlocked under the collection model.
  const legacyOwnedItemIds = txns
    .map((t: any) => legacyItemIdFromProduct(t.productIdentifier))
    .filter((id: string | null): id is string => !!id)
  return {
    studio,
    ownedCollectionIds: Array.from(new Set(ownedCollectionIds)),
    legacyOwnedItemIds: Array.from(new Set(legacyOwnedItemIds)),
  }
}

/**
 * Read the current entitlements from RevenueCat. Safe to call on boot —
 * returns an empty result when the SDK isn't available (web / Expo Go).
 */
export async function syncEntitlements(): Promise<Entitlements> {
  if (!Purchases) return { studio: false, ownedCollectionIds: [], legacyOwnedItemIds: [] }
  try {
    const info = await Purchases.getCustomerInfo()
    logTrialOutcome(info?.entitlements?.active?.[STUDIO_ENTITLEMENT])
    return entitlementsFromInfo(info)
  } catch {
    return { studio: false, ownedCollectionIds: [], legacyOwnedItemIds: [] }
  }
}

/**
 * Subscribe to Studio. Reads the current offering and buys the package matching
 * the chosen plan. Configure these in RevenueCat:
 *   - Offering "studio" with packages: Monthly + Annual
 *   - Both granting the "studio" entitlement
 * Returns true if the studio entitlement is active afterwards.
 */
export async function purchaseStudio(plan: StudioPlan): Promise<boolean> {
  if (!Purchases) throw new Error('Store not available on this platform')
  const offerings = await Purchases.getOfferings()
  const current = offerings?.current
  if (!current) throw new Error('Subscriptions aren’t available just yet. Please try again soon.')
  const pkg = plan === 'annual' ? current.annual : current.monthly
  if (!pkg) throw new Error('That plan isn’t available right now. Please try the other option.')
  const { customerInfo } = await Purchases.purchasePackage(pkg)
  const studio = customerInfo?.entitlements?.active?.[STUDIO_ENTITLEMENT]
  logStudioPurchase(pkg.product, studio)
  return !!studio
}

export interface StudioPrices {
  monthly: { price: string }
  annual: { price: string; perMonth: string; saving: string | null }
}

/**
 * Live Studio prices from the store, in the shopper's own currency, with the
 * annual plan's per-month price and its saving over 12 months of monthly
 * worked out from those prices. Returns null when the store isn't available
 * (web / Expo Go) or the offering hasn't loaded, so callers fall back to
 * STUDIO_PRICING. Because nothing here is hardcoded, changing a price in App
 * Store Connect updates the Studio screen without a new build.
 */
export async function getStudioPrices(): Promise<StudioPrices | null> {
  if (!Purchases) return null
  try {
    const offerings = await Purchases.getOfferings()
    const monthly = offerings?.current?.monthly?.product
    const annual = offerings?.current?.annual?.product
    if (!monthly?.priceString || !annual?.priceString) return null
    return {
      monthly: { price: monthly.priceString },
      annual: {
        price: annual.priceString,
        perMonth: annual.pricePerMonthString || formatPrice(annual.price / 12, annual.currencyCode),
        saving: annualSaving(monthly.price, annual.price),
      },
    }
  } catch {
    return null
  }
}

/**
 * Tell RevenueCat the Studio screen was shown to someone who could subscribe, so
 * its paywall charts can compare views with trials. Call once per opening.
 * Respects the usage analytics switch in Settings; no-ops without the store.
 */
export async function logPaywallShown() {
  try {
    if (!Purchases || !(await loadPrefs()).analytics) return
    // Offline still counts as a view, just without the offering attached.
    const offerings = await Purchases.getOfferings().catch(() => null)
    await Purchases.trackCustomPaywallImpression({
      paywallId: 'studio',
      offeringId: offerings?.current?.identifier ?? null,
    })
  } catch {}
}

/** "30%" when annual beats 12 × monthly by at least 5%, otherwise null. */
export function annualSaving(monthlyPrice: number, annualPrice: number): string | null {
  if (!(monthlyPrice > 0) || !(annualPrice > 0)) return null
  // Round down so the badge never overstates the saving.
  const pct = Math.floor((1 - annualPrice / (monthlyPrice * 12)) * 100)
  return pct >= 5 ? `${pct}%` : null
}

function formatPrice(amount: number, currencyCode?: string): string {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: currencyCode || 'USD' }).format(amount)
  } catch {
    return amount.toFixed(2)
  }
}

export interface StorePrice {
  /** Ready to show, in the shopper's own currency, e.g. "£5.99". */
  label: string
  amount: number
}

/**
 * Live App Store prices for the paid collections, by collection id. Anything the
 * store doesn't return (no store, offline, product not approved yet) is left out.
 */
export async function getCollectionPrices(
  collections: { id: string; free: boolean; productId?: string }[],
): Promise<Record<string, StorePrice>> {
  const idByProduct = new Map(
    collections.filter((c) => !c.free).map((c) => [storeProductId(c.id, c.productId), c.id]),
  )
  const prices: Record<string, StorePrice> = {}
  if (!Purchases || idByProduct.size === 0) return prices
  try {
    for (const product of await Purchases.getProducts([...idByProduct.keys()])) {
      const id = idByProduct.get(product.identifier)
      if (id && product.priceString) prices[id] = { label: product.priceString, amount: product.price }
    }
  } catch {}
  return prices
}

/**
 * Buy a single collection — owned forever.
 *
 * Prefers an explicit `productId` set on the collection in Sanity; otherwise
 * derives it from the collection id:
 *   com.paperandpetals.collection.<collectionId with hyphens as underscores>
 * e.g. Sanity id "col-spring" → product "com.paperandpetals.collection.col_spring"
 */
export async function purchaseCollection(collectionId: string, explicitProductId?: string): Promise<boolean> {
  if (!Purchases) throw new Error('Store not available on this platform')
  const productId = storeProductId(collectionId, explicitProductId)
  let products: any[] = []
  try {
    products = await Purchases.getProducts([productId])
  } catch (e: any) {
    throw new Error(`Couldn’t reach the store (${e?.message ?? e}).\n\nProduct: ${productId}`)
  }
  if (!products || products.length === 0) {
    // StoreKit returning nothing for an id means no such product is available
    // to this build — it doesn't exist in App Store Connect, it isn't "Ready to
    // Submit", or the Paid Applications Agreement isn't active. Naming the id
    // makes that checkable against App Store Connect instead of guessable.
    throw new Error(
      `This collection isn’t available to buy yet. You can unlock it with Studio.\n\n` +
        `No store product found for:\n${productId}`,
    )
  }
  const { customerInfo } = await Purchases.purchaseStoreProduct(products[0])
  const bought = customerInfo.nonSubscriptionTransactions?.find(
    (t: any) => t.productIdentifier === productId
  )
  logCollectionPurchase(products[0], bought?.purchaseDate)
  return !!bought
}

/**
 * Restore previously bought collections and any active subscription.
 * Returns the full entitlement picture so the store can sync.
 */
export async function restorePurchases(): Promise<Entitlements> {
  if (!Purchases) return { studio: false, ownedCollectionIds: [], legacyOwnedItemIds: [] }
  try {
    const info = await Purchases.restorePurchases()
    return entitlementsFromInfo(info)
  } catch {
    return { studio: false, ownedCollectionIds: [], legacyOwnedItemIds: [] }
  }
}
