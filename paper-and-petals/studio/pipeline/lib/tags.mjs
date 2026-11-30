// studio/pipeline/lib/tags.mjs
//
// Search tags for artwork — shared by ingest (new pieces) and scripts/tag.mjs
// (pieces uploaded before tags existed), so both ask for and store the same kind.

/** What the model is asked for, as the value of a "tags" JSON field. */
export const TAG_INSTRUCTION =
  'an array of 6–12 lowercase search words someone might type to find this piece: ' +
  'what it shows (e.g. "flower", "rose", "ribbon", "key", "bird", "map"), ' +
  'its style or era (e.g. "modern", "vintage", "victorian", "art nouveau", "botanical"), ' +
  'main colours (e.g. "pink", "gold"), and a season or occasion only if obvious ' +
  '(e.g. "christmas", "spring", "wedding"). Singular nouns; one or two words each; ' +
  'no words that describe every piece ("scrapbook", "sticker", "paper", "art")'

const MAX_TAGS = 12
const MAX_LEN = 24
/** Words that match everything in the shop, so they only make search worse. */
const TOO_GENERAL = new Set(['scrapbook', 'scrapbooking', 'sticker', 'stickers', 'paper', 'art', 'artwork', 'image', 'journal', 'item', 'piece'])

/**
 * Whatever the model returned, as a clean tag list: strings only, lowercase,
 * trimmed, no punctuation but spaces and hyphens, de-duplicated, capped.
 * Never throws — anything unusable becomes an empty list.
 */
export function cleanTags(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const t of raw) {
    if (typeof t !== 'string') continue
    const tag = t
      .toLowerCase()
      .replace(/[^a-z0-9 \-]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!tag || tag.length > MAX_LEN || TOO_GENERAL.has(tag) || out.includes(tag)) continue
    out.push(tag)
    if (out.length >= MAX_TAGS) break
  }
  return out
}
