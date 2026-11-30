// studio/pipeline/ingest.mjs
//
// Drop-a-folder content pipeline for Paper & Petals.
//
//   studio/incoming/
//     Spring Meadow/         ← one folder = one COLLECTION (bundle)
//       cover.png            ← optional explicit cover (else the first item is used)
//       collection.json      ← optional overrides { name, palette, price, free, whatYouGet,
//                                publishAt: "2026-11-18" | "now" }
//       pressed-rose.png
//       linen-paper.png
//     _free/                 ← special: images here become standalone FREE items (no collection)
//       washi-sage.png
//
// For each image it: removes the background (if needed) → trims + normalises →
// uploads the asset to Sanity → asks Claude (vision) for catalogue metadata →
// creates an `item` DRAFT. Each collection folder also creates a `collection`
// DRAFT referencing its items, with a cover and a "what you get" blurb.
//
// Nothing goes live: everything is written as `drafts.*`, so you review and
// publish in Sanity Studio.
//
// Usage (from studio/):
//   ANTHROPIC_API_KEY=... SANITY_WRITE_TOKEN=... npm run ingest
//   npm run ingest -- --batch          # generate all metadata via the Batch API (~50% cheaper, slower) then upload
//   npm run ingest -- --dry-run        # process + metadata only, write to pipeline/out, no upload
//   npm run ingest -- --drafts         # park in Studio for review instead of going live
//   npm run ingest -- --release-every 3          # NEW collections go live one every 3 days
//   npm run ingest -- --release-every 3 --release-start 2026-11-18   # …from that date
//   npm run ingest -- --model claude-opus-4-8
//   npm run ingest -- --remove-bg      # force background removal even if the PNG already has alpha
//   npm run ingest -- --no-bg          # never remove background
//   npm run ingest -- --input ./incoming

import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { fileTag, isSheetFile, sheetBase, pieceBase } from './lib/image.mjs'
import { assertSanityToken, preflightSanity } from './lib/auth.mjs'
import { createClient } from '@sanity/client'
import Anthropic from '@anthropic-ai/sdk'
import { TAG_INSTRUCTION, cleanTags } from './lib/tags.mjs'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))

// ─── Catalogue vocab (must match src/data/shop.ts + studio/schemas) ─────────────
const CATEGORIES = [
  'papers', 'stickers', 'tape', 'ephemera',
  'frames', 'type', 'paint', 'fabric', 'photos', 'details',
]

// A collection folder may group its art into one level of category subfolders
// ("Papers", "Stickers", "Writing and Typography", …). The folder name then
// *pins* the category instead of leaving it to the model — exact, and it saves
// the model from guessing. Accepts the app's labels, "and"/"&", or the bare id.
const CATEGORY_FOLDERS = {
  papers: 'papers', 'papers and backgrounds': 'papers', backgrounds: 'papers',
  stickers: 'stickers',
  tape: 'tape', 'tape and fasteners': 'tape', fasteners: 'tape',
  ephemera: 'ephemera',
  // Retired category: the folders still exist in Dropbox, so keep recognising
  // the names and file their pieces under decorative details.
  florals: 'details', 'florals and botanicals': 'details', botanicals: 'details',
  frames: 'frames', 'frames and containers': 'frames', containers: 'frames',
  type: 'type', typography: 'type', 'writing and typography': 'type', writing: 'type',
  paint: 'paint', 'paint and artistic': 'paint', artistic: 'paint',
  fabric: 'fabric', sewing: 'fabric', 'sewing and fabric': 'fabric',
  photos: 'photos', 'photos and memory keeping': 'photos', 'memory keeping': 'photos',
  details: 'details', 'decorative details': 'details', decorative: 'details',
}

/**
 * Fold a folder name to the form the table is keyed in, so the same category
 * survives however the generator spells it. Handles an ordering prefix
 * ("01_Papers", "10. Photos"), underscores/hyphens for spaces, and "&" for
 * "and" — i.e. "06_Tape_And_Fasteners" → "tape and fasteners".
 */
function normaliseFolderName(name) {
  return name
    .trim()
    .toLowerCase()
    .replace(/^\d+\s*[._)\-]*\s*/, '') // leading "01_", "10. ", "3 - "
    .replace(/&/g, ' and ')
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
const categoryForFolder = (name) => CATEGORY_FOLDERS[normaliseFolderName(name)] ?? null
const TONES = ['sage', 'forest', 'rose', 'mauve', 'blue', 'amber', 'cream', 'oxblood', 'gold']
// Resolution caps. The display asset is what you see (and enlarge) in the
// editor, so too small a cap looks soft on a big iPad canvas; the print asset
// is what buyers download. Both are env-tunable, and neither ever enlarges
// past the source.
// In-app display asset. 1600 was soft for full-page papers on an iPad — a
// background drawn across the whole spread had barely more pixels than the
// canvas it filled. Raising it costs storage and download, so grids ask the
// Sanity CDN for small renditions (src/lib/images.ts) and only the canvas
// pulls the full thing. Takes effect on the next ingest of a collection.
const MAX_DIM = Number(process.env.PP_MAX_DIM || 2400)
const PRINT_MAX = Number(process.env.PP_PRINT_MAX || 3000) // high-res asset for print download
const VISION_MAX = 640 // tiny thumbnail sent to Claude for metadata — image tokens scale with pixel area
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

// ─── Args + env ─────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
const hasFlag = (f) => argv.includes(f)
const getOpt = (f, dflt) => {
  const i = argv.indexOf(f)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt
}

const DRY_RUN = hasFlag('--dry-run')
// Published is the default — drafts were an extra review step that always ended
// in publishing anyway. `--drafts` still parks a batch in Studio for review;
// `--publish` is accepted and does nothing, so old commands keep working.
const FORCE_UPLOAD = hasFlag('--force-upload')
const DRAFTS = hasFlag('--drafts')
const PUBLISH = !DRAFTS
const FORCE_BG = hasFlag('--remove-bg')
const NO_BG = hasFlag('--no-bg')
const BATCH = hasFlag('--batch') // generate all metadata via the Batch API (~50% cheaper, slower)
const MODEL = getOpt('--model', 'claude-haiku-5-5')
// How hard Claude thinks before answering. Cataloguing one picture is a simple
// job, so `low` keeps it quick and cheap; `--effort medium` if names or tags
// ever read as careless.
const EFFORT = getOpt('--effort', 'low')
// Haiku 4.5 and older reject the effort setting, so `--model claude-haiku-4-5` still works.
const effortParam = /^claude-(haiku-4|3)/.test(MODEL) ? {} : { output_config: { effort: EFFORT } }
if (!['low', 'medium', 'high'].includes(EFFORT)) {
  console.error('--effort must be low, medium or high.')
  process.exit(1)
}
/**
 * Room for the reply. Haiku 5.5 thinks before answering and that thinking
 * counts here, so this is well above the ~200 tokens the JSON itself needs.
 */
const REPLY_TOKENS = 4000
const INPUT_DIR = path.resolve(getOpt('--input', path.join(SCRIPT_DIR, '..', 'incoming')))
const PRUNE = hasFlag('--prune')

// ── Staggered release ──────────────────────────────────────────────────────────
// Upload a batch in one sitting, release it over the following weeks. With
// --release-every N, each collection NEW to Sanity gets a publishAt N days after
// the previous one (and after any release already scheduled), and the app hides
// it — and its new pieces — until then. Collections already in Sanity keep the
// date they have; collection.json `publishAt` ("YYYY-MM-DD" or "now") overrides.
// Releases happen at midnight Brisbane time, which is already the release day
// nearly everywhere the app is sold, so `npm run notify` can reach each person
// at their own best hour that day.
const DAY_MS = 24 * 60 * 60 * 1000
const RELEASE_EVERY = Number(getOpt('--release-every', 0)) || 0
const RELEASE_START = getOpt('--release-start', '')
/** Midnight in Brisbane (UTC+10, no daylight saving) on a YYYY-MM-DD date. */
const releaseMidnight = (ymd) => Date.parse(`${ymd}T00:00:00+10:00`)
const brisbaneDate = (ms) => new Date(ms + 10 * 60 * 60 * 1000).toISOString().slice(0, 10)
let releaseCursor = 0 // next free release slot (ms), set up in main()
function nextRelease() {
  const at = releaseCursor
  releaseCursor += RELEASE_EVERY * DAY_MS
  return new Date(at).toISOString()
}
/** collection.json publishAt → ISO string, null for "now", undefined when absent. */
function overridePublishAt(v) {
  if (v == null || v === '') return undefined
  if (String(v).toLowerCase() === 'now') return null
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? releaseMidnight(String(v)) : Date.parse(String(v))
  if (!Number.isFinite(ms)) {
    console.warn(`  ⚠ collection.json publishAt ${JSON.stringify(v)} isn't a date — ignored`)
    return undefined
  }
  return new Date(ms).toISOString()
}
// --only <name> restricts the run to matching collection folders, so fixing one
// collection doesn't mean re-walking the whole catalogue. Repeatable, and
// comma-separated lists work too. Matching is loose: case, spaces, punctuation
// and ordering prefixes all fold away, and a partial name matches
// ("victorian" → "Victorian Rose").
const ONLY = argv
  .map((a, i) => (a === '--only' ? argv[i + 1] : null))
  .filter(Boolean)
  .flatMap((v) => v.split(','))
  .map((v) => v.trim())
  .filter(Boolean)
const loosen = (s) => s.toLowerCase().replace(/^\d+[_\-. ]+/, '').replace(/[^a-z0-9]/g, '')
const matchesOnly = (name) => {
  if (ONLY.length === 0) return true
  const n = loosen(name)
  return ONLY.some((o) => {
    const q = loosen(o)
    return q.length > 0 && (n === q || n.includes(q))
  })
}
const OUT_DIR = path.join(SCRIPT_DIR, 'out')

const PROJECT_ID = process.env.SANITY_PROJECT_ID || 'cv53e819'
const DATASET = process.env.SANITY_DATASET || 'production'
const SANITY_TOKEN = process.env.SANITY_WRITE_TOKEN
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY

// ─── Store product ids ──────────────────────────────────────────────────────────
// App Store identifiers can NEVER be reused, so a wiped-and-rebuilt catalogue
// needs fresh ones. Every collection gets its id pinned into Sanity (the app and
// the asc-iap-sync script both prefer the pinned value), namespaced by a series
// token — bump PP_PRODUCT_SERIES if you ever wipe and rebuild again.
// Keep in step with COLLECTION_SERIES in src/lib/revenuecat.ts.
const PRODUCT_PREFIX = 'com.paperandpetals.collection.'
const PRODUCT_SERIES = process.env.PP_PRODUCT_SERIES || 'r2'
const productIdForSlug = (s) => `${PRODUCT_PREFIX}${PRODUCT_SERIES}.${s.replace(/-/g, '_')}`

// ─── Clients ────────────────────────────────────────────────────────────────────
const anthropic = ANTHROPIC_API_KEY ? new Anthropic({ apiKey: ANTHROPIC_API_KEY }) : null
const sanity = !DRY_RUN
  ? createClient({ projectId: PROJECT_ID, dataset: DATASET, token: SANITY_TOKEN, apiVersion: '2024-10-01', useCdn: false })
  : null

// ─── Helpers ────────────────────────────────────────────────────────────────────
const slug = (s) =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 48)
const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex')

// Sanity's content lake is schemaless — the Studio schema governs what the
// EDITOR writes, not what the API accepts. A price that arrives as the string
// "5.99" (from a hand-written collection.json, or a model that quoted the
// number) is stored verbatim, and the app's `price.toFixed(2)` then throws.
// Everything written below is coerced to the type the schema promises.
const asNumber = (v, fallback) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[^0-9.-]/g, '')) : NaN
  return Number.isFinite(n) ? n : fallback
}
const asString = (v, fallback = '') => {
  if (typeof v === 'string') return v.trim() || fallback
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return fallback
}
const docId = (id) => (PUBLISH ? id : `drafts.${id}`)

// ─── Metadata cache ──────────────────────────────────────────────────────────────
// Claude metadata is keyed by the artwork's content hash and cached on disk, so
// re-running (or a dry-run followed by a real run) never re-charges for art that
// hasn't changed. Edit the art → new hash → regenerated. Delete the cache file to
// force a full re-generation.
const CACHE_FILE = path.join(SCRIPT_DIR, '.ingest-cache.json')
let metaCache = {}
let cacheDirty = false
async function loadCache() {
  try {
    metaCache = JSON.parse(await fs.readFile(CACHE_FILE, 'utf8'))
  } catch {
    metaCache = {}
  }
}
async function saveCache() {
  if (!cacheDirty) return
  try {
    await fs.writeFile(CACHE_FILE, JSON.stringify(metaCache, null, 2))
    cacheDirty = false
  } catch {
    /* best-effort */
  }
}

let bgRemover // lazily-loaded optional dependency
async function loadBgRemover() {
  if (bgRemover !== undefined) return bgRemover
  try {
    const mod = await import('@imgly/background-removal-node')
    bgRemover = mod.removeBackground ?? mod.default?.removeBackground ?? null
  } catch {
    bgRemover = null
    console.warn('  ⚠ background removal unavailable (npm i @imgly/background-removal-node to enable)')
  }
  return bgRemover
}

/** Prepare an already-cut-out image at full resolution → PNG buffer.
 *  Background removal/splitting is `extract`'s job and is NOT done here, so
 *  full-page opaque papers are kept whole. Pass --remove-bg to force removal. */
async function prepareBase(buf) {
  let working = buf
  if (FORCE_BG) {
    const remove = await loadBgRemover()
    if (remove) {
      try {
        // Hand the remover a real PNG Blob with an explicit type — a bare buffer
        // gets wrapped as a typeless blob and fails format detection.
        const pngInput = await sharp(working).png().toBuffer()
        const result = await remove(new Blob([pngInput], { type: 'image/png' }))
        working = Buffer.from(await result.arrayBuffer())
        console.log('  · removed background')
      } catch (e) {
        console.warn(`  ⚠ background removal failed (${e?.message ?? e}) — using original`)
      }
    }
  }
  const meta = await sharp(working).metadata()
  let img = sharp(working).ensureAlpha()
  // Only tighten genuine cut-outs (images with transparency). Opaque full-page
  // papers have no transparent margin and must stay full-bleed — don't trim them.
  if (meta.hasAlpha) {
    try {
      img = sharp(await img.trim().png().toBuffer())
    } catch {
      /* uniform image — nothing to trim */
    }
  }
  return img.png().toBuffer()
}

const resizePng = (buf, max) =>
  sharp(buf).resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true }).png().toBuffer()

/** Display-size PNG (used for covers). */
async function processImage(buf) {
  return resizePng(await prepareBase(buf), MAX_DIM)
}

/** Pull the first JSON object out of a model reply (tolerates prose / code fences). */
function parseJson(resp) {
  // Say why there is no JSON, rather than "no JSON in model reply".
  if (resp.stop_reason === 'refusal') {
    throw new Error(`Claude declined this one (${resp.stop_details?.category ?? 'no reason given'})`)
  }
  if (resp.stop_reason === 'max_tokens') throw new Error('reply was cut off before the JSON')
  const text = resp.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fenced ? fenced[1] : text
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end < 0) throw new Error(`no JSON in model reply: ${text.slice(0, 120)}`)
  return JSON.parse(body.slice(start, end + 1))
}

/** The messages.create params for one item's metadata (shared by live + batch). */
function itemParams(pngBuf, brandVoice, hint, notes = '') {
  const instruction =
    `Catalogue this single scrapbook element.${hint ? ` Context: ${hint}.` : ''}\n\n` +
    (notes
      ? `The artist's own generation prompts for this collection are below. Use them to ` +
        `inform an accurate name and description — match the piece you SEE to its prompt ` +
        `where possible, but trust the image over the text.\n<prompts>\n${notes}\n</prompts>\n\n`
      : '') +
    `Reply with ONLY a JSON object:\n` +
    `{ "name": string, "category": one of ${JSON.stringify(CATEGORIES)}, ` +
    `"tone": one of ${JSON.stringify(TONES)}, "glyph": a Feather icon name, "description": string, ` +
    `"tags": ${TAG_INSTRUCTION} }`
  return {
    model: MODEL,
    max_tokens: REPLY_TOKENS,
    ...effortParam,
    system: brandVoice,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: pngBuf.toString('base64') } },
          { type: 'text', text: instruction },
        ],
      },
    ],
  }
}

function normalizeItemMeta(m) {
  if (!CATEGORIES.includes(m.category)) m.category = 'details'
  if (!TONES.includes(m.tone)) m.tone = 'sage'
  m.tags = cleanTags(m.tags)
  return m
}

async function itemMetadata(pngBuf, brandVoice, hint, notes = '') {
  const resp = await anthropic.messages.create(itemParams(pngBuf, brandVoice, hint, notes))
  return normalizeItemMeta(parseJson(resp))
}

async function collectionMetadata(brandVoice, folderName, members, notes = '') {
  const list = members.map((m) => `- ${m.name} (${m.category}): ${m.description}`).join('\n')
  const instruction =
    `Write collection (bundle) metadata for a Paper & Petals collection named ` +
    `"${folderName}" containing these ${members.length} pieces:\n${list}\n\n` +
    (notes ? `The artist's generation prompts for this collection (extra context):\n<prompts>\n${notes}\n</prompts>\n\n` : '') +
    `Reply with ONLY a JSON object:\n` +
    `{ "name": a warm 1–4 word title (keep "${folderName}" if already good), ` +
    `"palette": one of ${JSON.stringify(TONES)}, ` +
    `"whatYouGet": ONE inviting sentence (no "this is", no emoji), ` +
    `"suggestedPrice": a USD number 1.99–6.99 scaled to the piece count, ending in .99 }`
  const resp = await anthropic.messages.create({
    model: MODEL,
    max_tokens: REPLY_TOKENS,
    ...effortParam,
    system: brandVoice,
    messages: [{ role: 'user', content: [{ type: 'text', text: instruction }] }],
  })
  const m = parseJson(resp)
  if (!TONES.includes(m.palette)) m.palette = members[0]?.tone ?? 'sage'
  return m
}

async function uploadAsset(pngBuf, filename) {
  const asset = await sanity.assets.upload('image', pngBuf, { filename, contentType: 'image/png' })
  return asset._id
}

function imageField(assetId) {
  return { _type: 'image', asset: { _type: 'reference', _ref: assetId } }
}

// ─── Run ────────────────────────────────────────────────────────────────────────
async function listImages(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const names = entries
    .filter((e) => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()) && !e.name.startsWith('cover.'))
    .map((e) => e.name)
    .sort()
  // Files still tagged _split/_cut haven't been prepped — ingesting a whole
  // sheet as one "item" is never right, so warn and skip them.
  const ready = []
  for (const name of names) {
    // "<base>.sheet.<ext>" is the printable full page kept beside its pieces —
    // it's a print asset, never an item of its own.
    if (isSheetFile(name)) continue
    if (fileTag(name)) console.warn(`  ⚠ ${name} is tagged "${fileTag(name)}" but unprocessed — run \`npm run prep\` first (skipped)`)
    else ready.push(name)
  }
  return ready
}

/**
 * Map of "<base>" → sheet filename for every "<base>.sheet.<ext>" in a folder.
 * A piece named "<base>-01.png" prints as its sheet, so a buyer downloading a
 * fussy-cut gets the whole 6-up page rather than one lonely cut-out.
 */
async function listSheets(dir) {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return {}
  }
  const map = {}
  for (const e of entries) {
    if (!e.isFile() || !IMAGE_EXTS.has(path.extname(e.name).toLowerCase())) continue
    const base = sheetBase(e.name)
    if (base) map[base] = e.name
  }
  return map
}

/**
 * Guard against dropping a WRAPPER folder into incoming/ — e.g. moving the
 * Dropbox "Art" folder in, so every theme becomes a "category" of one giant
 * collection and the real category folders sit a level too deep to be scanned.
 *
 * The tell is precise: a subfolder that isn't a category but which itself
 * contains category folders is a theme, not a category — so its parent is a
 * wrapper, not a collection. Returns the theme folders found inside `dir`.
 */
async function themesInsideOf(dir) {
  let subs = []
  try {
    subs = (await fs.readdir(dir, { withFileTypes: true })).filter(
      (e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_'),
    )
  } catch {
    return []
  }
  const themes = []
  for (const s of subs) {
    if (categoryForFolder(s.name)) continue // a real category folder
    let inner = []
    try {
      inner = (await fs.readdir(path.join(dir, s.name), { withFileTypes: true })).filter((e) => e.isDirectory())
    } catch {
      continue
    }
    if (inner.some((i) => categoryForFolder(i.name))) themes.push(s.name)
  }
  return themes
}

/** Abort before any work if incoming/ holds wrapper folders instead of collections. */
async function assertNoWrapperFolders(folders) {
  const problems = []
  for (const folder of folders) {
    if (folder.name.startsWith('.') || folder.name.startsWith('_')) continue
    const themes = await themesInsideOf(path.join(INPUT_DIR, folder.name))
    if (themes.length > 0) problems.push({ wrapper: folder.name, themes })
  }
  if (problems.length === 0) return

  console.error('\n✖ incoming/ has a folder level too many.\n')
  for (const p of problems) {
    console.error(`  "${p.wrapper}" isn't a collection — it holds ${p.themes.length} theme(s):`)
    for (const t of p.themes) console.error(`      ${t}`)
  }
  console.error('\nEach THEME should sit directly in incoming/, with its category folders inside:')
  console.error('    incoming/')
  console.error(`      ${problems[0].themes[0]}/`)
  console.error('        Papers/  Stickers/  Frames/  …')
  console.error('\nAs it stands each wrapper would become ONE collection, its themes would')
  console.error('be treated as categories, and art inside the real category folders would')
  console.error('be skipped entirely.')
  console.error(`\nFix: move the theme folders up one level, out of "${problems[0].wrapper}".`)
  console.error('Nothing was uploaded.')
  process.exit(1)
}

/**
 * Every ingestable image in a collection: loose files in the collection root,
 * plus one level of category subfolders whose name pins the item's category.
 * Each entry carries its own folder's sheet map, so a "<base>.sheet.png" beside
 * the pieces in Papers/ prints those pieces, not something from another folder.
 */
async function listCollectionImages(dir) {
  const out = []
  const rootSheets = await listSheets(dir)
  for (const filename of await listImages(dir)) {
    out.push({ dir, filename, category: null, sheets: rootSheets, folder: null })
  }

  let entries = []
  try {
    entries = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory())
  } catch {
    return out
  }
  for (const e of entries) {
    // _originals / _done / dotfolders are working folders, never content.
    if (e.name.startsWith('.') || e.name.startsWith('_')) continue
    const sub = path.join(dir, e.name)
    const category = categoryForFolder(e.name)
    if (!category) {
      console.warn(`  ⚠ subfolder "${e.name}" isn't a known category — the model will pick one per item`)
    }
    const sheets = await listSheets(sub)
    for (const filename of await listImages(sub)) {
      out.push({ dir: sub, filename, category, sheets, folder: e.name })
    }
  }
  return out
}

async function readOverrides(dir) {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, 'collection.json'), 'utf8'))
  } catch {
    return {}
  }
}

const NOTES_MAX = 6000

/**
 * Generation prompts / notes for a collection: any .md file(s) dropped in the
 * folder (e.g. the daily prompt file). Fed to Claude as context so item names
 * and descriptions match the artist's intent. Never treated as artwork.
 */
async function readPromptNotes(dir) {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return ''
  }
  const mds = entries
    .filter(
      (e) =>
        e.isFile() &&
        // Notes are .md/.txt, or any file simply called "prompts" (no extension).
        (/\.(md|txt)$/i.test(e.name) || /^prompts?$/i.test(e.name)),
    )
    .map((e) => e.name)
    .sort()
  let out = ''
  for (const name of mds) {
    try {
      out += (out ? '\n\n' : '') + (await fs.readFile(path.join(dir, name), 'utf8')).trim()
    } catch {
      /* unreadable — skip */
    }
  }
  if (out.length > NOTES_MAX) out = out.slice(0, NOTES_MAX) + '\n…(truncated)'
  return out
}

async function processOneImage(dir, filename, { free, brandVoice, hint, notes, sheets, category }) {
  console.log(`  • ${filename}`)
  const raw = await fs.readFile(path.join(dir, filename))
  const hash = sha1(raw)

  // Decode once, and only if something below actually needs the pixels — an
  // item that is already in Sanity needs none of this.
  let basePromise = null
  const getBase = () => (basePromise ??= prepareBase(raw))

  // Reuse cached metadata for unchanged art — no Claude call, no charge.
  let cached = metaCache[hash]
  if (cached) {
    console.log('    · cached metadata (no charge)')
  } else {
    // Send a small thumbnail (not the full display image) — image tokens scale
    // with pixel area, so this is the biggest cost lever.
    const thumb = await resizePng(await getBase(), VISION_MAX)
    cached = await itemMetadata(thumb, brandVoice, hint, notes)
    metaCache[hash] = cached
    cacheDirty = true
    await saveCache()
  }
  // A category subfolder is authoritative — apply it to a copy so the shared
  // cache keeps the model's own answer (the same art could sit elsewhere).
  const meta = category && category !== cached.category ? { ...cached, category } : cached
  // Content-hash id → stable across renames/moves, so re-runs overwrite the same
  // draft instead of creating duplicates.
  const id = `${slug(meta.name) || 'item'}-${hash.slice(0, 8)}`

  if (DRY_RUN) {
    await fs.mkdir(OUT_DIR, { recursive: true })
    await fs.writeFile(path.join(OUT_DIR, `item-${id}.png`), await resizePng(await getBase(), MAX_DIM))
    return { id, meta, assetId: null, free }
  }

  // Already uploaded, unchanged? The id carries the art's content hash, so a
  // matching document means these exact pixels are already in Sanity with both
  // assets attached. Re-resizing and re-uploading them is the whole cost of a
  // re-run — thousands of multi-megabyte PNGs for art that didn't move.
  const existing = existingItems.get(docId(`item-${id}`))
  if (existing && existing.asset && existing.print && !FORCE_UPLOAD) {
    console.log('    · already in Sanity — skipped (--force-upload to redo)')
    skippedUploads++
    return { id, meta, assetId: existing.asset, free }
  }

  const base = await getBase()
  const display = await resizePng(base, MAX_DIM)
  // Print asset: the full sheet this piece was cut from, when prep kept one —
  // so the download is the whole printable page, not the single cut-out.
  let print
  const sheetName = sheets?.[pieceBase(filename) ?? '']
  if (sheetName) {
    try {
      const sheetRaw = await fs.readFile(path.join(dir, sheetName))
      print = await resizePng(await prepareBase(sheetRaw), PRINT_MAX)
      console.log(`    · print = ${sheetName} (full page)`)
    } catch (e) {
      console.warn(`    ⚠ sheet ${sheetName} unreadable (${e?.message ?? e}) — printing the piece instead`)
    }
  }
  if (!print) print = await resizePng(base, PRINT_MAX)

  const assetId = await uploadAsset(display, `${id}.png`)
  const printAssetId = await uploadAsset(print, `${id}-print.png`)
  const doc = {
    _id: docId(`item-${id}`),
    _type: 'item',
    name: meta.name,
    category: meta.category,
    free,
    tone: meta.tone,
    glyphFallback: meta.glyph,
    description: meta.description,
    // Metadata cached before tags existed has none — keep whatever `npm run tag`
    // or the Studio already gave this piece rather than wiping it.
    ...(meta.tags?.length
      ? { tags: meta.tags }
      : existing?.tags?.length
        ? { tags: existing.tags }
        : {}),
    asset: imageField(assetId),
    printAsset: imageField(printAssetId),
  }
  await sanity.createOrReplace(doc)
  console.log(`    ↳ ${doc._id}  [${meta.category} · ${meta.tone}]  "${meta.description}"`)
  return { id, meta, assetId, free, created: true }
}

async function processCollectionFolder(dir, folderName, brandVoice, { forceFree = false } = {}) {
  // Name AND location: a collection folder can sit at the top level or inside
  // _free/, and from the name alone there is no telling which — nor whether a
  // folder you thought you had moved is still being read from somewhere.
  const rel = path.relative(INPUT_DIR, dir)
  console.log(
    `\n📦 Collection: ${folderName}` +
      (rel === folderName ? '' : `   [incoming/${rel.split(path.sep).join('/')}]`) +
      (forceFree ? '   · FREE' : ''),
  )
  const overrides = await readOverrides(dir)
  const notes = await readPromptNotes(dir)
  if (notes) console.log('  · using prompt notes (.md) as context')
  const entries = await listCollectionImages(dir)
  if (entries.length === 0) {
    console.log('  (no images — skipped)')
    return
  }
  const foldered = entries.filter((e) => e.folder).length
  if (foldered) {
    const cats = [...new Set(entries.filter((e) => e.folder).map((e) => e.folder))]
    console.log(`  · ${foldered} piece(s) across ${cats.length} category folder(s): ${cats.join(', ')}`)
  }

  const items = []
  const seenIds = new Set()
  for (const entry of entries) {
    try {
      const it = await processOneImage(entry.dir, entry.filename, {
        free: forceFree || overrides.free === true,
        brandVoice,
        hint: entry.folder
          ? `a "${entry.folder}" piece in the "${folderName}" collection`
          : `part of the "${folderName}" collection`,
        notes,
        sheets: entry.sheets,
        category: entry.category,
      })
      // Skip duplicate art (same content hash → same id) so the collection never
      // references the same piece twice (which would collide on _key / React key).
      if (seenIds.has(it.id)) {
        console.log(`    · duplicate of an earlier piece — not added twice`)
        continue
      }
      seenIds.add(it.id)
      items.push(it)
    } catch (err) {
      console.warn(`    ⚠ skipped ${entry.filename}: ${err?.message ?? err}`)
    }
  }
  if (items.length === 0) {
    console.log('  (no usable images — collection skipped)')
    return
  }

  // Collection-level metadata (overrides win; failures fall back to defaults).
  let ai = {}
  try {
    if (anthropic) ai = await collectionMetadata(brandVoice, folderName, items.map((i) => i.meta), notes)
  } catch (e) {
    console.warn(`  ⚠ collection metadata failed (${e?.message ?? e}) — using folder name + defaults`)
  }
  const name = asString(overrides.name ?? ai.name, folderName)
  const palette = asString(overrides.palette ?? ai.palette, items[0]?.meta.tone ?? 'sage')
  const whatYouGet = asString(overrides.whatYouGet ?? ai.whatYouGet)
  const rawPrice = overrides.price ?? ai.suggestedPrice
  const price = asNumber(rawPrice, 4.99)
  if (rawPrice != null && typeof rawPrice !== 'number') {
    console.log(`  · price ${JSON.stringify(rawPrice)} wasn't a number — stored as ${price}`)
  }
  const free = forceFree || overrides.free === true

  // Cover: explicit cover.* file → upload; else reuse the first item's asset.
  let coverAssetId = items[0]?.assetId ?? null
  const coverFile = (await fs.readdir(dir)).find((n) => n.toLowerCase().startsWith('cover.'))
  if (coverFile && !DRY_RUN) {
    const coverPng = await processImage(await fs.readFile(path.join(dir, coverFile)), coverFile)
    coverAssetId = await uploadAsset(coverPng, `collection-${slug(name)}-cover.png`)
  }

  // Release date — decided before the dry-run return so the preview shows it.
  const collectionSlug = slug(name)
  const collectionDocId = docId(`collection-${collectionSlug}`)
  let prev = null
  try {
    prev = await sanity.fetch('*[_id == $id][0]{productId, announcedAt, announceId, publishAt}', {
      id: collectionDocId,
    })
  } catch {
    /* fetch failed — treated as new, which only matters with --release-every */
  }
  const explicit = overridePublishAt(overrides.publishAt)
  const publishAt =
    explicit !== undefined
      ? (explicit ?? undefined)
      : prev
        ? (prev.publishAt ?? undefined)
        : RELEASE_EVERY
          ? nextRelease()
          : undefined
  const scheduled = !!publishAt && Date.parse(publishAt) > Date.now()
  const releaseNote = scheduled ? ` · releases ${brisbaneDate(Date.parse(publishAt))}` : ' · live now'

  if (DRY_RUN) {
    await fs.mkdir(OUT_DIR, { recursive: true })
    await fs.writeFile(
      path.join(OUT_DIR, `collection-${slug(folderName)}.json`),
      JSON.stringify({ name, palette, price, free, whatYouGet, pieceCount: items.length, items: items.map((i) => ({ id: `item-${i.id}`, ...i.meta })) }, null, 2),
    )
    // A free collection has no price; printing one read as if it were for sale.
    console.log(
      `  ↳ (dry-run) ${name} · ${items.length} pieces · ${free ? 'FREE' : `$${price}`} · ${palette}${releaseNote}`,
    )
    return
  }

  // Pin the store product id. An explicit value wins (collection.json, or one
  // already set in Sanity — never clobber a deliberate pin on a re-run);
  // otherwise derive it from the slug within the current series.
  // `announcedAt` (set by `npm run notify`) is carried over the same way: the
  // write below replaces the whole document, and losing it would announce a
  // re-cut collection as new all over again.
  // `announceId` (its scheduled notification) is carried over too.
  let productId = overrides.productId || prev?.productId
  const announcedAt = prev?.announcedAt
  const announceId = prev?.announceId
  if (!productId) productId = productIdForSlug(collectionSlug)

  const doc = {
    _id: collectionDocId,
    _type: 'collection',
    name,
    palette,
    free,
    price,
    productId,
    whatYouGet,
    announcedAt,
    announceId,
    publishAt,
    cover: coverAssetId ? imageField(coverAssetId) : undefined,
    // Weak refs so the draft validates before the member items are published.
    items: items.map((i) => ({ _type: 'reference', _key: i.id, _ref: `item-${i.id}`, _weak: true })),
  }
  // Pieces this collection used to have but no longer does — a re-prep that
  // splits differently leaves the old cut-outs behind, and the app lists EVERY
  // published item (not just referenced ones), so they'd still show in the shop.
  let stale = []
  try {
    // Look at both the draft and the published copy: a collection first
    // ingested with --drafts and later re-run live (or the reverse)
    // still needs its old pieces found.
    const bare = collectionDocId.replace(/^drafts\./, '')
    const prev = await sanity.fetch('array::unique(*[_id in $ids].items[]._ref)', {
      ids: [bare, `drafts.${bare}`],
    })
    const keep = new Set(items.map((i) => `item-${i.id}`))
    stale = (prev ?? []).filter((ref) => ref && !keep.has(ref))
  } catch {
    /* no previous version — nothing to prune */
  }

  await sanity.createOrReplace(doc)
  console.log(`  ↳ ${doc._id}  ${items.length} pieces · $${price} · ${palette}${releaseNote}`)

  // A scheduled collection's pieces wait with it: the app lists every released
  // item (Studio's drawer shows them all), so new art would otherwise appear
  // before its collection does. Only pieces written in this run, or already
  // waiting on a date, are touched — art shared with a live collection stays
  // visible.
  if (scheduled) {
    let waiting = []
    try {
      waiting = await sanity.fetch('*[_id in $ids && defined(publishAt)]._id', {
        ids: items.map((i) => docId(`item-${i.id}`)),
      })
    } catch {
      /* none known to be waiting */
    }
    const hold = new Set([...items.filter((i) => i.created).map((i) => docId(`item-${i.id}`)), ...waiting])
    if (hold.size) {
      const tx = [...hold].reduce((t, id) => t.patch(id, (p) => p.set({ publishAt })), sanity.transaction())
      try {
        await tx.commit()
        console.log(`     ${hold.size} new piece(s) held until ${brisbaneDate(Date.parse(publishAt))} too`)
      } catch (e) {
        console.warn(`     ⚠ couldn't hold the pieces back (${e?.message ?? e}) — they may show early`)
      }
    }
  }
  console.log(`     product: ${productId}`)

  if (stale.length) {
    if (PRUNE) {
      // Delete both the published doc and any draft of it.
      const tx = stale.reduce((t, ref) => t.delete(ref).delete(`drafts.${ref}`), sanity.transaction())
      try {
        await tx.commit()
        console.log(`     pruned ${stale.length} piece(s) this collection no longer contains`)
      } catch (e) {
        console.warn(`     ⚠ prune failed (${e?.message ?? e}) — the old pieces are still in Sanity`)
      }
    } else {
      console.log(
        `     ⚠ ${stale.length} old piece(s) from a previous run are no longer in this collection,\n` +
          `       but stay published and WILL still appear in the app. Re-run with --prune to delete them.`,
      )
    }
  }
}

/**
 * Loose images sitting directly in _free/ become standalone free items (no
 * collection). Theme SUBfolders of _free are handled as free collections by
 * listCollectionFolders, not here.
 */
async function processFreeFolder(dir, brandVoice) {
  const notes = await readPromptNotes(dir)
  const sheets = await listSheets(dir)
  let files = []
  try {
    files = await listImages(dir)
  } catch {
    return
  }
  if (files.length === 0) return
  console.log(`\n🆓 Free items (${files.length} standalone piece(s))`)
  for (const filename of files) {
    try {
      await processOneImage(dir, filename, {
        free: true,
        brandVoice,
        hint: 'a free starter-set piece',
        notes,
        sheets,
        category: null,
      })
    } catch (err) {
      console.warn(`    ⚠ skipped ${filename}: ${err?.message ?? err}`)
    }
  }
}

/**
 * Every collection folder to process, in order:
 *   incoming/<Theme>/            → a paid collection
 *   incoming/_free/<Theme>/      → a FREE collection (whole theme free, no product)
 * Loose images in _free/ are standalone free items and are handled separately.
 */
async function listCollectionFolders() {
  const out = []
  let entries = []
  try {
    entries = (await fs.readdir(INPUT_DIR, { withFileTypes: true })).filter((e) => e.isDirectory())
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    if (e.name === '_free') {
      let subs = []
      try {
        subs = (await fs.readdir(path.join(INPUT_DIR, e.name), { withFileTypes: true })).filter(
          (s) => s.isDirectory() && !s.name.startsWith('.') && !s.name.startsWith('_'),
        )
      } catch {
        /* no free collections */
      }
      for (const s of subs) {
        out.push({ dir: path.join(INPUT_DIR, e.name, s.name), name: s.name, free: true })
      }
      continue
    }
    if (e.name.startsWith('_')) continue // _originals, _done, _live, _not_using, …
    out.push({ dir: path.join(INPUT_DIR, e.name), name: e.name, free: false })
  }
  // Everything downstream (the batch pre-pass included) walks this list, so
  // --only narrows the whole run from here.
  return ONLY.length ? out.filter((c) => matchesOnly(c.name)) : out
}

/** Every collection folder name, ignoring --only — used for a helpful error. */
async function listAllCollectionNames() {
  const saved = ONLY.splice(0, ONLY.length)
  try {
    return (await listCollectionFolders()).map((c) => c.name)
  } finally {
    ONLY.push(...saved)
  }
}

/**
 * Item documents already in Sanity, by id, with whether both their assets are
 * attached. The id ends in the art's content hash, so a match means these exact
 * pixels are already up — and the resize-and-upload can be skipped entirely.
 * That work, not the metadata, is what makes a re-run slow: thousands of
 * multi-megabyte PNGs resized twice and sent again for art that never moved.
 */
let existingItems = new Map()
let skippedUploads = 0

async function loadExistingItems() {
  // Loaded even with --force-upload: re-uploading must still keep each piece's tags.
  if (DRY_RUN) return
  try {
    const rows = await sanity.fetch(
      '*[_type == "item"]{_id, tags, "asset": asset.asset._ref, "print": printAsset.asset._ref}',
    )
    existingItems = new Map(rows.map((r) => [r._id, r]))
    console.log(
      `${existingItems.size} item(s) already in Sanity` +
        (FORCE_UPLOAD ? ' — re-uploading all (--force-upload).' : ' — unchanged art will be skipped.'),
    )
  } catch (e) {
    // Can't tell what's there, so upload everything: slower, but never wrong.
    console.warn(`Couldn't list existing items (${e?.message ?? e}) — uploading everything.`)
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Pre-generate every not-yet-cached item's metadata through the Batch API
 * (~50% cheaper) and store it in the cache. The normal upload pass then runs
 * cache-only, making no live per-item calls. Submitted in chunks to stay well
 * under the batch size/payload limits.
 */
async function runBatchPrepass(folders, brandVoice) {
  const requests = []
  const seen = new Set()
  // Same set the real run walks: every collection folder (including free
  // collections under _free/), plus loose standalone items in _free/ itself.
  const targets = [
    ...(await listCollectionFolders()),
    ...(ONLY.length ? [] : [{ dir: path.join(INPUT_DIR, '_free'), name: '_free', free: true, loose: true }]),
  ]
  for (const target of targets) {
    const dir = target.dir
    const hint = target.loose
      ? 'a free starter-set piece'
      : `part of the "${target.name}" collection`
    const notes = await readPromptNotes(dir)
    let entries = []
    try {
      entries = target.loose
        ? (await listImages(dir)).map((filename) => ({ dir, filename, folder: null }))
        : await listCollectionImages(dir)
    } catch {
      continue
    }
    for (const entry of entries) {
      let raw
      try {
        raw = await fs.readFile(path.join(entry.dir, entry.filename))
      } catch {
        continue
      }
      const hash = sha1(raw)
      if (metaCache[hash] || seen.has(hash)) continue
      seen.add(hash)
      try {
        const thumb = await resizePng(await prepareBase(raw), VISION_MAX)
        const itemHint = entry.folder ? `a "${entry.folder}" piece — ${hint}` : hint
        requests.push({ custom_id: hash, params: itemParams(thumb, brandVoice, itemHint, notes) })
      } catch (e) {
        console.warn(`  ⚠ ${entry.filename}: ${e?.message ?? e}`)
      }
    }
  }

  if (requests.length === 0) {
    console.log('Batch: everything is already cached — nothing to generate.\n')
    return
  }

  const CHUNK = 100
  console.log(`Batch: generating metadata for ${requests.length} new piece(s) via the Batch API (~50% cheaper).\n`)
  for (let i = 0; i < requests.length; i += CHUNK) {
    const chunk = requests.slice(i, i + CHUNK)
    const label = `chunk ${Math.floor(i / CHUNK) + 1}/${Math.ceil(requests.length / CHUNK)}`
    const batch = await anthropic.messages.batches.create({ requests: chunk })
    console.log(`  ${label}: submitted ${chunk.length} (batch ${batch.id}) — polling…`)
    let status = batch
    while (status.processing_status !== 'ended') {
      await sleep(20000)
      status = await anthropic.messages.batches.retrieve(batch.id)
      const c = status.request_counts ?? {}
      console.log(`    … ${status.processing_status} (succeeded ${c.succeeded ?? 0}, errored ${c.errored ?? 0})`)
    }
    let ok = 0
    let bad = 0
    for await (const r of await anthropic.messages.batches.results(batch.id)) {
      if (r.result?.type === 'succeeded') {
        try {
          metaCache[r.custom_id] = normalizeItemMeta(parseJson(r.result.message))
          cacheDirty = true
          ok++
        } catch {
          bad++
        }
      } else {
        bad++
      }
    }
    await saveCache()
    console.log(`  ${label}: cached ${ok}${bad ? `, ${bad} failed (will retry live)` : ''}.`)
  }
  console.log('')
}

async function main() {
  if (!anthropic) {
    console.error('Missing ANTHROPIC_API_KEY — needed for metadata generation.')
    process.exit(1)
  }
  if (!DRY_RUN) {
    // Check credentials BEFORE any work: metadata is generated per item before
    // its upload, so a bad token would otherwise burn a Claude call for every
    // piece and fail 26 times over.
    assertSanityToken(SANITY_TOKEN, 'upload (or use --dry-run)')
    await preflightSanity(sanity, PROJECT_ID)
  }

  await loadCache()

  let brandVoice = ''
  try {
    brandVoice = await fs.readFile(path.join(SCRIPT_DIR, 'brand-voice.md'), 'utf8')
  } catch {
    console.warn('No brand-voice.md found — descriptions will use the default voice.')
  }

  let folders
  try {
    folders = (await fs.readdir(INPUT_DIR, { withFileTypes: true })).filter((e) => e.isDirectory())
  } catch {
    console.error(`Input folder not found: ${INPUT_DIR}\nCreate it and drop collection folders inside.`)
    process.exit(1)
  }
  if (folders.length === 0) {
    console.log(`Nothing to ingest in ${INPUT_DIR}.`)
    return
  }

  // Catch a wrapper folder before spending anything on metadata.
  await assertNoWrapperFolders(folders)

  console.log(`Ingesting from ${INPUT_DIR}`)
  console.log(
    `Mode: ${DRY_RUN ? 'DRY RUN (no upload) — would write ' : ''}` +
      `${PUBLISH ? 'LIVE documents' : 'DRAFTS (review in Studio)'}` +
      `${BATCH ? ' · BATCH metadata' : ''} · model: ${MODEL}\n`,
  )

  const skipped = folders
    .filter((f) => f.name.startsWith('_') && f.name !== '_free')
    .map((f) => f.name)
  if (skipped.length) console.log(`Skipping staging folders: ${skipped.join(', ')}`)

  await loadExistingItems()

  const collections = await listCollectionFolders()
  if (ONLY.length) {
    if (collections.length === 0) {
      console.error(
        `No collection folder in ${INPUT_DIR} matches --only ${ONLY.join(', ')}.\n` +
          `Available: ${(await listAllCollectionNames()).join(', ') || '(none)'}`,
      )
      process.exit(1)
    }
    console.log(`Only: ${collections.map((c) => c.name).join(', ')}\n`)
  }

  // Staggered release: the first free slot is the later of the start date
  // (default tomorrow, Brisbane) and one interval after the last release
  // already scheduled — so a second batch queues behind the first.
  if (RELEASE_EVERY) {
    let start = RELEASE_START
      ? releaseMidnight(RELEASE_START)
      : releaseMidnight(brisbaneDate(Date.now() + DAY_MS))
    if (!Number.isFinite(start)) {
      console.error(`--release-start must be a date like 2026-11-18 (got ${JSON.stringify(RELEASE_START)}).`)
      process.exit(1)
    }
    try {
      const last = await sanity.fetch(
        '*[_type == "collection" && !(_id in path("drafts.**")) && publishAt > now()] | order(publishAt desc)[0].publishAt',
      )
      if (last) start = Math.max(start, Date.parse(last) + RELEASE_EVERY * DAY_MS)
    } catch {
      /* nothing scheduled yet */
    }
    releaseCursor = start
    console.log(
      `Releasing NEW collections one every ${RELEASE_EVERY} day(s), from ${brisbaneDate(start)} (Brisbane).\n`,
    )
  }

  // Batch mode: pre-generate all new metadata cheaply, then the loop runs cache-only.
  if (BATCH) await runBatchPrepass(folders, brandVoice)

  for (const c of collections) {
    await processCollectionFolder(c.dir, c.name, brandVoice, { forceFree: c.free })
  }
  // Loose images sitting directly in _free/ (standalone free items).
  if (!ONLY.length) await processFreeFolder(path.join(INPUT_DIR, '_free'), brandVoice)

  await saveCache()
  if (skippedUploads) {
    console.log(`\n${skippedUploads} piece(s) were already in Sanity and were not re-uploaded.`)
  }
  console.log(
    `\n✓ Done.${
      DRY_RUN
        ? ` Review metadata in ${OUT_DIR}`
        : PUBLISH
          ? ' Live in the app now.'
          : ' Review and publish the drafts in Sanity Studio.'
    }`,
  )
}

main().catch((e) => {
  console.error('\nIngest failed:', e?.message ?? e)
  process.exit(1)
})
