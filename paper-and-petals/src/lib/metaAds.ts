// Tells Meta which installs, first pages and purchases came from its ads, so
// app-install campaigns can be measured. iOS only; does nothing on web, in Expo
// Go and on Android. The full setup and event list is in META-ADS.md.
//
// Installs and launches are logged natively by the SDK (app.json turns that on).
// This file adds the app's own events, the tracking permission question, and the
// off switch in Settings.

import { NativeModules, Platform } from 'react-native'
import { getItem, loadPrefs, setItem } from './storage'

// The SDK's native modules are called directly. The package's JS entry point
// also loads its Login and Share views, which this app never uses.
const Settings = Platform.OS === 'ios' ? NativeModules.FBSettings : null
const Events = Platform.OS === 'ios' ? NativeModules.FBAppEventsLogger : null

type Params = Record<string, string | number>

/**
 * Settings → "Usage analytics & ad measurement". The SDK remembers this between
 * launches, so its own install and launch events stop too.
 */
export function setMetaEnabled(on: boolean) {
  try {
    Settings?.setAutoLogAppEventsEnabled(on)
    Settings?.setAdvertiserIDCollectionEnabled(on)
  } catch {}
}

let asking: Promise<void> | null = null

/**
 * Apple's "Allow … to track your activity" question. iOS shows it once ever, so
 * later calls return straight away. Skipped for anyone who has turned analytics
 * off: they've already said no.
 */
export function askToTrack(): Promise<void> {
  asking ??= ask()
    .catch(() => {})
    .finally(() => {
      asking = null
    })
  return asking
}

async function ask() {
  if (!Settings || !(await loadPrefs()).analytics) return
  const { requestTrackingPermissionsAsync } = require('expo-tracking-transparency')
  const { granted } = await requestTrackingPermissionsAsync()
  // From iOS 17 the SDK reads the answer itself; earlier versions need telling.
  Settings.setAdvertiserTrackingEnabled(granted)
}

async function log(event: string, value: number, params: Params = {}) {
  try {
    if (!Events || !(await loadPrefs()).analytics) return
    Events.logEvent(event, value, params)
  } catch {}
}

// ─── Firsts ───────────────────────────────────────────────────────────────────

const checked = new Set<string>()

async function logFirst(event: string) {
  // Checked once per run: page edits call this on every save.
  if (checked.has(event)) return
  checked.add(event)
  const key = `pp:meta:${event}`
  if ((await getItem(key)) === '1') return
  await setItem(key, '1')
  await log(event, 0)
}

/** Someone started a journal of their own (the app comes with one already). */
export function logFirstJournal() {
  logFirst('FirstJournalCreated').catch(() => {})
}

/** Someone put their first piece on any page. */
export function logFirstPage() {
  logFirst('FirstPageCreated').catch(() => {})
}

// ─── Purchases ────────────────────────────────────────────────────────────────

/** The parts of a RevenueCat product used here. */
interface Product {
  identifier: string
  price: number
  currencyCode: string
}

/** The parts of RevenueCat's Studio entitlement used here. */
interface StudioEntitlement {
  periodType: string
  latestPurchaseDate: string
}

const KEY_TRIAL = 'pp:meta:studio-trial'
const DAY_MS = 24 * 60 * 60 * 1000

/**
 * "Buying" something already owned succeeds without a charge and hands back the
 * original purchase, which must not count as a new sale.
 */
const isNew = (date?: string) => !!date && Date.now() - Date.parse(date) < DAY_MS

export async function logCollectionPurchase(product: Product, purchaseDate?: string) {
  try {
    if (!Events || !isNew(purchaseDate) || !(await loadPrefs()).analytics) return
    Events.logPurchase(product.price, product.currencyCode, {
      fb_content_id: product.identifier,
      fb_content_type: 'product',
    })
  } catch {}
}

const logSubscribe = (p: Product) =>
  log('Subscribe', p.price, { fb_currency: p.currencyCode, fb_content_id: p.identifier })

/** Studio was just bought: a free trial, or paid from day one. */
export async function logStudioPurchase(product: Product, studio?: StudioEntitlement) {
  try {
    if (!studio || !isNew(studio.latestPurchaseDate)) return
    if (studio.periodType !== 'TRIAL') {
      // Forget any earlier trial, or the next launch would report this twice.
      await setItem(KEY_TRIAL, '')
      return await logSubscribe(product)
    }
    // No money has changed hands yet, so the trial carries no value. Remember
    // the plan, so the first payment can be reported when it happens.
    const { identifier, price, currencyCode } = product
    await setItem(KEY_TRIAL, JSON.stringify({ identifier, price, currencyCode }))
    await log('StartTrial', 0, { fb_currency: currencyCode, fb_content_id: identifier })
  } catch {}
}

/**
 * Called on launch. Apple charges for a trial while the app is closed, so the
 * first payment is noticed the next time the app opens.
 */
export async function logTrialOutcome(studio?: StudioEntitlement) {
  try {
    const saved = await getItem(KEY_TRIAL)
    if (!saved || studio?.periodType === 'TRIAL') return
    // Studio missing can also mean RevenueCat was offline, so keep waiting.
    if (!studio) return
    await setItem(KEY_TRIAL, '')
    await logSubscribe(JSON.parse(saved))
  } catch {}
}
