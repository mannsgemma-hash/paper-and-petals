// Journal cover art. Each cover is a background-removed PNG of a finished
// junk-journal front cover; the home shelf and the cover picker both read
// from this roster. Add a new cover by dropping the PNG into assets/covers/
// and appending an entry here (with `square: true` for scrapbook art).

import type { PageSizeKey } from './pageSizes';

export interface JournalCoverArt {
  key: string;
  label: string;
  source: number;
  /** Square art, for scrapbook journals. Tall unless set. */
  square?: boolean;
}

export const JOURNAL_COVERS: JournalCoverArt[] = [
  { key: 'botanical', label: 'Botanical', source: require('../../assets/covers/journal_botanical_no_background.png') },
  { key: 'meadow', label: 'Meadow', source: require('../../assets/covers/journal_meadow_no_background.png') },
  { key: 'pressedflowers', label: 'Pressed Flowers', source: require('../../assets/covers/journal_pressedflowers_no_background.png') },
  { key: 'lavender', label: 'Lavender', source: require('../../assets/covers/journal_lavender_no_background.png') },
  { key: 'autumn', label: 'Autumn', source: require('../../assets/covers/journal_autumn_no_background.png') },
  { key: 'cottage', label: 'Cottage', source: require('../../assets/covers/journal_cottage2_no_background.png') },
  { key: 'linen', label: 'Linen', source: require('../../assets/covers/journal_linen_no_background.png') },
  { key: 'classic', label: 'Classic', source: require('../../assets/covers/journal_no_background.png') },
  { key: 'seaside', label: 'Seaside', source: require('../../assets/covers/journal_seaside_no_background.png') },
  { key: 'holly', label: 'Winter Holly', source: require('../../assets/covers/journal_holly_no_background.png') },
  { key: 'christmas', label: 'Christmas', source: require('../../assets/covers/journal_christmas_no_background.png') },
  { key: 'wanderlust', label: 'Wanderlust', source: require('../../assets/covers/journal_wanderlust_no_background.png') },
  { key: 'rose', label: 'Rose Garden', source: require('../../assets/covers/journal_rose_no_background.png') },
  { key: 'midnight', label: 'Midnight', source: require('../../assets/covers/journal_midnight_no_background.png') },
];

/**
 * The covers to offer for a page size: art of the matching shape. Until there
 * is any square art, scrapbooks can wear the tall covers.
 */
export function coversFor(pageSize: PageSizeKey): JournalCoverArt[] {
  const square = JOURNAL_COVERS.filter((c) => c.square);
  if (pageSize === 'square' && square.length > 0) return square;
  return JOURNAL_COVERS.filter((c) => !c.square);
}

// Covers taken out of the picker. Journals saved with one of these keys show
// the replacement instead, so nobody's existing journal loses its cover.
const RETIRED_COVERS: Record<string, string> = {
  paris: 'wanderlust',
  paris2: 'wanderlust',
};

export function coverSource(key?: string): number | undefined {
  const k = key && RETIRED_COVERS[key] ? RETIRED_COVERS[key] : key;
  return JOURNAL_COVERS.find((c) => c.key === k)?.source;
}

/** A cover key chosen at random — used when a fresh journal has no pick yet. */
export function randomCoverKey(): string {
  const tall = coversFor('journal');
  return tall[Math.floor(Math.random() * tall.length)].key;
}
