// The page sizes a journal can have, chosen when it is started and fixed after
// that: pieces are saved at positions on the page, so changing the size of a
// journal with work in it would leave them in the wrong places.

export type PageSizeKey = 'journal' | 'square';

export interface PageGeom {
  key: PageSizeKey;
  /** One page, in the units pieces are placed in. */
  pageW: number;
  /** What is on screen at once: two facing pages, or a single one. */
  spreadW: number;
  spreadH: number;
  /** One page at a time, with no facing page and no inside covers. */
  single: boolean;
  /** Most screens (spreads, or single pages) a journal can hold. */
  maxPages: number;
}

export const PAGE_SIZES: Record<PageSizeKey, PageGeom> = {
  journal: { key: 'journal', pageW: 360, spreadW: 720, spreadH: 500, single: false, maxPages: 30 },
  // Same height as a journal page, so pieces and lettering start out at the
  // same size on both. Twice the count, as each holds one page rather than two.
  square: { key: 'square', pageW: 500, spreadW: 500, spreadH: 500, single: true, maxPages: 60 },
};

/** Journals made before there was a choice have no size saved: the original one. */
export function pageGeom(key?: string): PageGeom {
  return key === 'square' ? PAGE_SIZES.square : PAGE_SIZES.journal;
}
