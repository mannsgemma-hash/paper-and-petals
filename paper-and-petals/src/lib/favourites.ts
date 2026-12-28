// Hearted artwork: the ids of shop pieces the person marked as favourites,
// newest first. Kept on the device, like uploads and journals.

import { getItem, setItem } from './storage'

const KEY = 'pp:favourite-items'

export async function loadFavourites(): Promise<string[]> {
  try {
    const parsed = JSON.parse((await getItem(KEY)) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** Persist the list. Never throws. */
export async function persistFavourites(ids: string[]): Promise<void> {
  try {
    await setItem(KEY, JSON.stringify(ids))
  } catch {
    // Best-effort: a storage failure must not break the drawer.
  }
}
