// Tiny persistent key-value helper + "first open of the day" launch logic.
// Uses AsyncStorage when available, falling back to localStorage on web and
// an in-memory map otherwise — so it never throws, it just degrades.

import type { LaunchState } from '../store/app';

type KVStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

let asyncStorage: KVStore | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  asyncStorage = require('@react-native-async-storage/async-storage').default;
} catch {
  asyncStorage = null;
}

const memory = new Map<string, string>();

function webStorage(): Storage | null {
  try {
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    return ls ?? null;
  } catch {
    return null;
  }
}

export async function getItem(key: string): Promise<string | null> {
  if (asyncStorage) {
    try {
      return await asyncStorage.getItem(key);
    } catch {
      // fall through to the next backend
    }
  }
  const ls = webStorage();
  if (ls) return ls.getItem(key);
  return memory.get(key) ?? null;
}

export async function setItem(key: string, value: string): Promise<void> {
  if (asyncStorage) {
    try {
      await asyncStorage.setItem(key, value);
      return;
    } catch {
      // fall through to the next backend
    }
  }
  const ls = webStorage();
  if (ls) {
    ls.setItem(key, value);
    return;
  }
  memory.set(key, value);
}

// ─── Launch state ─────────────────────────────────────────────────────────────

const KEY_WELCOME_COMPLETE = 'pp:welcome-complete';
const KEY_LAST_OPEN_DATE = 'pp:last-open-date';

/** Local calendar date as YYYY-MM-DD. */
export function todayKey(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/**
 * Boot routing: no completed welcome → 'new'; otherwise 'returning'.
 */
export async function resolveLaunchState(): Promise<LaunchState> {
  const welcomeComplete = await getItem(KEY_WELCOME_COMPLETE);
  return welcomeComplete ? 'returning' : 'new';
}

/** Stamp today so subsequent opens this day route straight to the tabs. */
export async function markOpenedToday(): Promise<void> {
  await setItem(KEY_LAST_OPEN_DATE, todayKey());
}

/** Called when the welcome flow finishes: also counts as today's open. */
export async function markWelcomeComplete(): Promise<void> {
  await setItem(KEY_WELCOME_COMPLETE, '1');
  await markOpenedToday();
}

// ─── Editor onboarding ──────────────────────────────────────────────────────────

const KEY_EDITOR_TIPS_SEEN = 'pp:editor-tips-seen';

export async function hasSeenEditorTips(): Promise<boolean> {
  return (await getItem(KEY_EDITOR_TIPS_SEEN)) === '1';
}

export async function markEditorTipsSeen(): Promise<void> {
  await setItem(KEY_EDITOR_TIPS_SEEN, '1');
}

const KEY_HOME_TOUR_SEEN = 'pp:home-tour-seen';

export async function hasSeenHomeTour(): Promise<boolean> {
  return (await getItem(KEY_HOME_TOUR_SEEN)) === '1';
}

export async function markHomeTourSeen(): Promise<void> {
  await setItem(KEY_HOME_TOUR_SEEN, '1');
}

// ─── Settings ─────────────────────────────────────────────────────────────────

/** The Settings switches. Each one is read by the code it controls. */
export interface Prefs {
  /** PostHog usage analytics and error reports (see analytics.ts). */
  analytics: boolean;
  /** OneSignal tag `notify_new_items` — weekly shop drops. */
  notifyNewItems: boolean;
  /** OneSignal tag `notify_collections` — larger seasonal collections. */
  notifyCollections: boolean;
  /** OneSignal tag `notify_reminders` — a nudge after a couple of weeks away. */
  notifyReminders: boolean;
  /**
   * Stamp "made with Paper & Petals" on exported spreads. Only Studio members
   * can turn it off; free exports always carry it (see editor exportSpread).
   */
  exportMark: boolean;
}

// Notifications start off: Apple only allows promotional pushes to people who
// opted in through the app's own wording (guideline 4.5.4). The question in
// engagement.ts, or a switch in Settings, turns them on.
export const DEFAULT_PREFS: Prefs = {
  analytics: true,
  notifyNewItems: false,
  notifyCollections: false,
  notifyReminders: false,
  exportMark: true,
};

const KEY_PREFS = 'pp:prefs';

export async function loadPrefs(): Promise<Prefs> {
  const raw = await getItem(KEY_PREFS);
  if (!raw) return DEFAULT_PREFS;
  try {
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_PREFS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return DEFAULT_PREFS;
  }
}

export async function savePrefs(prefs: Prefs): Promise<void> {
  await setItem(KEY_PREFS, JSON.stringify(prefs));
}
