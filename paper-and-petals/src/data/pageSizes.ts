// The page sizes a journal can have, chosen when it is started and fixed after
// that: pieces are saved at positions on the page, so changing the size of a
// journal with work in it would leave them in the wrong places.

export type PageSizeKey = 'journal' | 'square';

export interface PageGeom {
  /** One page, in the units pieces are placed in. */
  pageW: number;
  /** The two facing pages together. */
  spreadW: number;
  spreadH: number;
}

export const PAGE_SIZES: Record<PageSizeKey, PageGeom> = {
  journal: { pageW: 360, spreadW: 720, spreadH: 500 },
  // Same height as a journal page, so a piece starts out covering the same
  // share of the page's height on both.
  square: { pageW: 500, spreadW: 1000, spreadH: 500 },
};

/** Journals made before there was a choice have no size saved: the original one. */
export function pageGeom(key?: string): PageGeom {
  return key === 'square' ? PAGE_SIZES.square : PAGE_SIZES.journal;
}
