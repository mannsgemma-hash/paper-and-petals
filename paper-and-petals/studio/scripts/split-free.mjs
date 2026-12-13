// studio/scripts/split-free.mjs
//
// Slim each big free collection to ~30 pieces and move the rest into a new
// paid companion collection.
//
// Safe by default: with no flag it only READS (no token needed) and writes
// split-review.html, a page showing every piece with its picture. Green = stays
// free, grey = moves to the paid companion. Click a card to swap it, then press
// "Save keep list" to download keep-list.txt.
//
// Usage (from studio/):
//   node scripts/split-free.mjs                                # preview, change nothing
//   node scripts/split-free.mjs --from keep-list.txt           # preview using your picks
//   node scripts/split-free.mjs --from keep-list.txt --yes     # do it (needs SANITY_WRITE_TOKEN)
//   node scripts/split-free.mjs --yes                          # do it with the automatic picks
//
// Through npm, flags need a `--` first:  npm run split-free -- --yes
// On Windows PowerShell:  $env:SANITY_WRITE_TOKEN="sk..."
//
// What --yes does, per collection:
//   · creates the paid companion (price, name, description, palette and cover
//     copied from the free one so it isn't blank; replace the cover later)
//   · moves the non-kept pieces into it
//   · turns off each moved piece's own `free` switch, or it would stay free
// What it never does: delete an item, delete an image, or touch anything else.
// Pieces already placed on someone's page keep showing — pages store the image
// URL itself, and no image is removed.
//
// The new collections are created HIDDEN (publishAt in 2099) so nobody sees a
// Buy button before the App Store product exists. After the IAP sync, set
// "Publish at" on each to today in Sanity Studio.

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createClient } from '@sanity/client'
import { assertSanityToken, explainSanityError } from '../pipeline/lib/auth.mjs'

const projectId = process.env.SANITY_PROJECT_ID || 'cv53e819'
const dataset = process.env.SANITY_DATASET || 'production'
const token = process.env.SANITY_WRITE_TOKEN

const YES = process.argv.includes('--yes')
const fromIdx = process.argv.indexOf('--from')
const FROM = fromIdx > -1 ? process.argv[fromIdx + 1] : null
const KEEP = 30
const PRICE = 5.99
const HIDDEN_UNTIL = '2099-01-01T00:00:00.000Z'

if (YES) assertSanityToken(token, 'create the paid collections')

/** Free collection name → its paid companion. */
const PLAN = [
  {
    from: 'Spring Pastels',
    id: 'collection-spring-pastels-full-bloom',
    name: 'Spring Pastels in Full Bloom',
    whatYouGet: 'More blossom-soft papers, washi and watercolour blooms for airy, light-filled spring spreads.',
  },
  {
    from: 'Romantic Vintage',
    id: 'collection-romantic-vintage-keepsakes',
    name: 'Romantic Vintage Keepsakes',
    whatYouGet: 'Lace, love letters, faded roses and ribbon to finish tender, heirloom-style pages.',
  },
  {
    from: "The Victorian Apiarist's Honey Ledger",
    id: 'collection-apiarists-summer-hives',
    name: "The Apiarist's Summer Hives",
    whatYouGet: 'Honeycomb papers, golden tapes and bee-stamped labels for warm, sunlit summer pages.',
  },
  {
    from: "The Victorian Umbrella Maker's Rainy Workshop",
    id: 'collection-umbrella-makers-showroom',
    name: "The Umbrella Maker's Showroom",
    whatYouGet: 'Striped canopies, raindrop papers and rainy-day ephemera for cosy, wet-weather spreads.',
  },
  {
    from: "The Edwardian Seed Merchant's Catalogue",
    id: 'collection-seed-merchants-glasshouse',
    name: "The Seed Merchant's Glasshouse",
    whatYouGet: 'Seed packets, glasshouse labels and pressed greenery for patient, growing-season pages.',
  },
]

const client = createClient({ projectId, dataset, token, apiVersion: '2024-10-01', useCdn: false })

const QUERY = `*[_type == "collection" && free == true && !(_id in path("drafts.**")) && name in $names]{
  _id, name, palette, cover,
  "items": items[]{ _key, _ref, "name": @->name, "category": @->category, "free": @->free, "thumb": @->asset.asset->url }
}`

/**
 * Automatic pick: round-robin across categories so every kind of piece is in
 * the free half (a full spread stays possible), spread evenly through each
 * category so it isn't just the first few of a sheet.
 */
function autoKeep(items) {
  const byCat = new Map()
  for (const it of items) {
    const c = it.category ?? 'other'
    if (!byCat.has(c)) byCat.set(c, [])
    byCat.get(c).push(it)
  }
  const quota = new Map([...byCat.keys()].map((c) => [c, 0]))
  let left = Math.min(KEEP, items.length)
  while (left > 0) {
    let progressed = false
    for (const [c, list] of byCat) {
      if (left === 0) break
      if (quota.get(c) < list.length) {
        quota.set(c, quota.get(c) + 1)
        left--
        progressed = true
      }
    }
    if (!progressed) break
  }
  const keep = new Set()
  for (const [c, list] of byCat) {
    const k = quota.get(c)
    for (let i = 0; i < k; i++) keep.add(list[Math.floor(((i + 0.5) * list.length) / k)]._ref)
  }
  return keep
}

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

function reviewPage(groups) {
  const card = (it, kept) => `
    <label class="card"><input type="checkbox" value="${esc(it._ref)}" ${kept ? 'checked' : ''}>
      ${it.thumb ? `<img loading="lazy" src="${esc(it.thumb)}?w=240&fit=max">` : '<div class="noimg">no image</div>'}
      <b>${esc(it.name ?? 'unnamed')}</b><small>${esc(it.category)}</small></label>`
  const section = (g) => {
    const sorted = [...g.col.items].sort((a, b) => String(a.category).localeCompare(String(b.category)))
    return `<h2>${esc(g.col.name)} <small>→ paid: ${esc(g.plan.name)}</small> <span class="n" data-col="${esc(g.col._id)}"></span></h2>
      <div class="grid" data-col="${esc(g.col._id)}">${sorted.map((it) => card(it, g.keep.has(it._ref))).join('')}</div>`
  }
  return `<!doctype html><meta charset="utf-8"><title>Free collection split</title>
<style>
  body{font:14px system-ui,sans-serif;margin:0;padding:72px 20px 40px;background:#f6f3ee;color:#2b2b2b}
  header{position:fixed;inset:0 0 auto;background:#fff;border-bottom:1px solid #ddd;padding:12px 20px;display:flex;gap:10px;align-items:center;z-index:1}
  header b{margin-right:auto}
  button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #2f4a3a;background:#2f4a3a;color:#fff;cursor:pointer}
  h2 small{font-weight:normal;color:#777}.n{font-size:13px;font-weight:normal;color:#2f4a3a}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
  .card{display:flex;flex-direction:column;gap:3px;background:#fff;border:3px solid #ccc;border-radius:8px;padding:8px;cursor:pointer;opacity:.5}
  .card:has(input:checked){border-color:#3a8a55;opacity:1}
  .card input{display:none}
  .card img,.noimg{width:100%;height:120px;object-fit:contain;background:repeating-conic-gradient(#eee 0 25%,#fff 0 50%) 0 0/16px 16px}
  small{color:#777}
</style>
<header><b>Green = stays free. Grey = moves to the paid collection. Click a card to swap it.</b>
  <button onclick="save()">Save keep list</button></header>
${groups.map(section).join('')}
<script>
  function count() {
    document.querySelectorAll('.grid').forEach((g) => {
      const n = g.querySelectorAll('input:checked').length
      document.querySelector('.n[data-col="' + g.dataset.col + '"]').textContent = n + ' free, ' + (g.querySelectorAll('input').length - n) + ' paid'
    })
  }
  function save() {
    const ids = [...document.querySelectorAll('input:checked')].map((b) => b.value)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([ids.join('\\n') + '\\n'], { type: 'text/plain' }))
    a.download = 'keep-list.txt'
    a.click()
  }
  document.addEventListener('change', count); count()
</script>`
}

async function main() {
  console.log(`Dataset ${projectId}/${dataset}\n`)
  const cols = await client.fetch(QUERY, { names: PLAN.map((p) => p.from) })

  let picked = null
  if (FROM) {
    picked = new Set(readFileSync(FROM, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
    console.log(`Using your keep list: ${FROM} (${picked.size} pieces)\n`)
  }

  const groups = []
  for (const plan of PLAN) {
    const col = cols.find((c) => c.name === plan.from)
    if (!col) {
      console.log(`! "${plan.from}" not found as a free collection — skipped.`)
      continue
    }
    const items = (col.items ?? []).filter((i) => i && i._ref)
    const keep = picked ? new Set(items.filter((i) => picked.has(i._ref)).map((i) => i._ref)) : autoKeep(items)
    groups.push({ plan, col, keep, items })
  }

  for (const g of groups) {
    const kept = g.items.filter((i) => g.keep.has(i._ref))
    const moved = g.items.filter((i) => !g.keep.has(i._ref))
    const cats = (list) => {
      const o = {}
      for (const i of list) o[i.category] = (o[i.category] ?? 0) + 1
      return Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ')
    }
    console.log(`── ${g.col.name}: ${g.items.length} pieces`)
    console.log(`   stays free: ${kept.length}  (${cats(kept)})`)
    console.log(`   → ${g.plan.name}: ${moved.length}  (${cats(moved)})\n`)
    if (kept.length === 0 || moved.length === 0) {
      console.error(`! ${g.col.name} would end up with an empty half. Stopping; nothing changed.`)
      process.exit(1)
    }
  }

  if (!YES) {
    const out = resolve('split-review.html')
    writeFileSync(out, reviewPage(groups))
    console.log(`Wrote ${out}`)
    console.log('Nothing changed. Open it, click to swap any piece, press "Save keep list", then:')
    console.log('  node scripts/split-free.mjs --from <path to keep-list.txt> --yes\n')
    return
  }

  for (const g of groups) {
    const exists = await client.fetch('count(*[_id in [$id, "drafts." + $id]])', { id: g.plan.id })
    if (exists) {
      console.log(`! ${g.plan.name} already exists — skipped ${g.col.name} so nothing is moved twice.`)
      continue
    }
    const kept = g.items.filter((i) => g.keep.has(i._ref))
    const moved = g.items.filter((i) => !g.keep.has(i._ref))
    const ref = (i) => ({ _type: 'reference', _key: i._key, _ref: i._ref })

    let tx = client.transaction().create({
      _id: g.plan.id,
      _type: 'collection',
      name: g.plan.name,
      whatYouGet: g.plan.whatYouGet,
      palette: g.col.palette,
      ...(g.col.cover ? { cover: g.col.cover } : {}),
      free: false,
      price: PRICE,
      // Pin the store id the app expects (series r2, like ingest does); the
      // app's and IAP sync's fallbacks differ, so never leave it to them.
      productId: 'com.paperandpetals.collection.r2.' + g.plan.id.replace(/^collection-/, '').replace(/-/g, '_'),
      publishAt: HIDDEN_UNTIL,
      items: moved.map(ref),
    })
    tx = tx.patch(g.col._id, (p) => p.set({ items: kept.map(ref) }))
    for (const i of moved) if (i.free === true) tx = tx.patch(i._ref, (p) => p.set({ free: false }))
    await tx.commit()
    console.log(`✓ ${g.col.name}: ${kept.length} stay free; ${moved.length} moved to ${g.plan.name} (hidden until you publish it).`)
  }
  console.log('\nDone. No items or images were deleted.')
  console.log('Next: replace each new cover, run the App Store IAP sync, import in RevenueCat,')
  console.log('then set "Publish at" on each new collection to today.\n')
}

main().catch((err) => {
  if (err?.statusCode) explainSanityError(err, projectId)
  else console.error(err)
  process.exit(1)
})
