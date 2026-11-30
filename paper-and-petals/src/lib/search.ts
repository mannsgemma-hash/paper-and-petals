// src/lib/search.ts
//
// One search rule for the shop and the editor drawer: every word typed must
// turn up somewhere in a piece's name, category or search tags. "pink rose"
// finds a piece tagged rose + pink; "flowers" also finds "flower".

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

/** The words of a search, lowercased; empty when nothing was typed. */
export function searchWords(query: string): string[] {
  return norm(query).split(/[^a-z0-9]+/).filter(Boolean);
}

/** "flowers" → "flower", "boxes" → "box": enough to forgive a plural. */
const singular = (w: string) =>
  w.length > 4 && w.endsWith('es') && /(x|ch|sh|ss)es$/.test(w)
    ? w.slice(0, -2)
    : w.length > 3 && w.endsWith('s') && !w.endsWith('ss')
      ? w.slice(0, -1)
      : w;

/**
 * True when every search word appears in one of the texts. `words` comes from
 * `searchWords`, worked out once per search rather than once per piece.
 */
export function matchesWords(words: string[], texts: (string | undefined | null)[]): boolean {
  if (words.length === 0) return true;
  const hay = norm(texts.filter(Boolean).join(' '));
  return words.every((w) => hay.includes(w) || hay.includes(singular(w)));
}
