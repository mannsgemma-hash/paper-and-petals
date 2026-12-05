// studio/scripts/prune-orphans.mjs
//
// Delete every item no collection points at.
//
// The catalogue is sold as collections, so an item belonging to none of them is
// invisible in the shop and unreachable in the editor — except for Studio
// subscribers, who see every item there is, and for anything flagged `free`,
// which shows in the shop's free grid regardless. So they aren't merely untidy;
// they leak.
//
// They accumulate on their own: re-cutting a sheet gives its pieces new content
// hashes and so new documents, while the previous run's stay published. Ingest
// only clears those for a collection it re-processes (`--prune`), which is no
// help once the art has been moved out of `incoming/`.
//
// Safe by default: with no flag it only LISTS. Deletes exactly what it listed —
// by id, not by re-running the query — so nothing can change underneath it.
//
// Usage (from studio/):
//   node scripts/prune-orphans.mjs                 # list, delete nothing
//   node scripts/prune-orphans.mjs --yes           # delete them
//   node scripts/prune-orphans.mjs --yes --assets  # also drop the images they held
//   node scripts/prune-orphans.mjs --keep-free     # spare loose free pieces
//
// Reviewing before deleting (recommended when the list is long):
//   node scripts/prune-orphans.mjs --review        # writes orphans-review.html
//     Open it in a browser: every orphan with its picture, all ticked. Untick
//     what should stay, press "Save delete list" → delete-list.txt.
//   node scripts/prune-orphans.mjs --from delete-list.txt          # list only those
//   node scripts/prune-orphans.mjs --from delete-list.txt --yes    # delete only those
//   --from deletes only ids that are in the file AND still in no collection.
//
// Through npm, flags need a `--` first:  npm run prune-orphans -- --review
//
// On Windows PowerShell:  $env:SANITY_WRITE_TOKEN="sk..."

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createClient } from '@sanity/client'
import { assertSanityToken, explainSanityError } from '../pipeline/lib/auth.mjs'
import { findOrphans, ITEMS_QUERY, COLLECTION_REFS_QUERY } from '../pipeline/lib/orphans.mjs'

const projectId = process.env.SANITY_PROJECT_ID || 'cv53e819'
const dataset = process.env.SANITY_DATASET || 'production'
const token = process.env.SANITY_WRITE_TOKEN
assertSanityToken(token, 'delete items')

const YES = process.argv.includes('--yes')
const ASSETS = process.argv.includes('--assets')
const KEEP_FREE = process.argv.includes('--keep-free')
const REVIEW = process.argv.includes('--review')
const fromIdx = process.argv.indexOf('--from')
const FROM = fromIdx > -1 ? process.argv[fromIdx + 1] : null
if (fromIdx > -1 && (!FROM || FROM.startsWith('--'))) {
  console.error('--from needs a file, e.g. --from delete-list.txt')
  process.exit(1)
}

const client = createClient({ projectId, dataset, token, apiVersion: '2024-10-01', useCdn: false })

/** Delete in batches — one transaction per 100 so a big sweep doesn't time out. */
async function deleteIds(ids) {
  let done = 0
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100)
    const tx = batch.reduce((t, id) => t.delete(id).delete(`drafts.${id}`), client.transaction())
    await tx.commit({ visibility: 'async' })
    done += batch.length
    process.stdout.write(`\r  deleted ${done}/${ids.length}…`)
  }
  process.stdout.write('\n')
}

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

/** A self-contained page: every orphan with its picture and a tick box. */
function reviewPage(stranded, loose) {
  const byName = (a, b) => String(a.name).localeCompare(String(b.name)) || a._id.localeCompare(b._id)
  const card = (o) => `
    <label class="card"><input type="checkbox" value="${esc(o._id)}" checked>
      ${o.thumb ? `<img loading="lazy" src="${esc(o.thumb)}?w=240&fit=max&auto=format">` : '<div class="noimg">no image</div>'}
      <b>${esc(o.name ?? 'unnamed')}</b>
      <small>${esc(o.category)} · added ${esc(String(o._createdAt ?? '').slice(0, 10))}</small>
      <small class="id">${esc(o._id)}</small></label>`
  const section = (title, list) =>
    `<h2>${esc(title)} (${list.length})</h2><div class="grid">${[...list].sort(byName).map(card).join('')}</div>`
  return `<!doctype html><meta charset="utf-8"><title>Orphan review</title>
<style>
  body{font:14px system-ui,sans-serif;margin:0;padding:72px 20px 40px;background:#f6f3ee;color:#2b2b2b}
  header{position:fixed;inset:0 0 auto;background:#fff;border-bottom:1px solid #ddd;padding:12px 20px;display:flex;gap:10px;align-items:center;z-index:1}
  header b{margin-right:auto}
  button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #999;background:#fff;cursor:pointer}
  button.go{background:#2f4a3a;color:#fff;border-color:#2f4a3a}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
  .card{display:flex;flex-direction:column;gap:3px;background:#fff;border:2px solid #c0392b;border-radius:8px;padding:8px;cursor:pointer}
  .card:has(input:not(:checked)){border-color:#ccc;opacity:.55}
  .card img,.noimg{width:100%;height:140px;object-fit:contain;background:repeating-conic-gradient(#eee 0 25%,#fff 0 50%) 0 0/16px 16px}
  .noimg{display:grid;place-items:center;color:#999}
  small{color:#777}.id{font-size:11px;word-break:break-all}
</style>
<header><b>Ticked (red) = delete. Untick anything to keep. <span id="n"></span></b>
  <button onclick="all(true)">Tick all</button><button onclick="all(false)">Untick all</button>
  <button class="go" onclick="save()">Save delete list</button></header>
${section('In no collection', stranded)}
${section('In no collection, flagged FREE', loose)}
<script>
  const boxes = () => [...document.querySelectorAll('input[type=checkbox]')]
  const count = () => (document.getElementById('n').textContent = boxes().filter((b) => b.checked).length + ' of ' + boxes().length + ' ticked')
  function all(v) { boxes().forEach((b) => (b.checked = v)); count() }
  function save() {
    const ids = boxes().filter((b) => b.checked).map((b) => b.value)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([ids.join('\\n') + '\\n'], { type: 'text/plain' }))
    a.download = 'delete-list.txt'
    a.click()
  }
  document.addEventListener('change', count); count()
</script>`
}

async function main() {
  console.log(`Dataset ${projectId}/${dataset}\n`)

  const [items, collections] = await Promise.all([
    client.fetch(ITEMS_QUERY),
    client.fetch(COLLECTION_REFS_QUERY),
  ])

  const orphans = findOrphans(items, collections)
  const loose = orphans.filter((o) => o.free === true)
  const stranded = orphans.filter((o) => o.free !== true)
  let doomed = KEEP_FREE ? stranded : orphans

  if (REVIEW) {
    const out = resolve('orphans-review.html')
    writeFileSync(out, reviewPage(stranded, loose))
    console.log(`${orphans.length} item(s) in no collection (${loose.length} flagged free).`)
    console.log(`Wrote ${out}`)
    console.log('Open it, untick anything to keep, press "Save delete list", then:')
    console.log('  npm run prune-orphans -- --from <path to delete-list.txt>\n')
    return
  }

  if (FROM) {
    const wanted = new Set(
      readFileSync(FROM, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
    )
    const orphanIds = new Set(orphans.map((o) => o._id))
    const skipped = [...wanted].filter((id) => !orphanIds.has(id))
    doomed = orphans.filter((o) => wanted.has(o._id))
    console.log(`${FROM}: ${wanted.size} id(s).`)
    if (skipped.length) {
      console.log(`  ${skipped.length} skipped — no longer orphans or not found (never deleted):`)
      for (const id of skipped.slice(0, 15)) console.log(`    · ${id}`)
      if (skipped.length > 15) console.log(`    · …and ${skipped.length - 15} more`)
    }
    console.log(`\n── Will delete (${doomed.length}) ──`)
    for (const o of doomed) console.log(`  · ${o._id}  (${o.name ?? 'unnamed'})${o.free ? '  [free]' : ''}`)
    if (!YES) {
      console.log(`\n${doomed.length} item(s) would be deleted. Nothing changed.`)
      console.log('Re-run with --yes to delete exactly these.\n')
      return
    }
    if (doomed.length === 0) return
    console.log(`\nDeleting ${doomed.length} item(s)…`)
    await deleteIds(doomed.map((o) => o._id))
    console.log('\n✓ Done. Their images are still in the dataset.\n')
    return
  }

  console.log(`${items.length} item(s), ${collections.length} collection(s).`)
  console.log(`${items.length - orphans.length} belong to a collection.\n`)

  if (orphans.length === 0) {
    console.log('✓ Nothing to prune — every item belongs to a collection.\n')
    return
  }

  console.log(`── In no collection (${stranded.length}) ──`)
  for (const o of stranded.slice(0, 15)) console.log(`  · ${o._id}  (${o.name ?? 'unnamed'})`)
  if (stranded.length > 15) console.log(`  · …and ${stranded.length - 15} more`)

  if (loose.length) {
    console.log(`\n── In no collection, but flagged FREE (${loose.length}) ──`)
    for (const o of loose.slice(0, 15)) console.log(`  · ${o._id}  (${o.name ?? 'unnamed'})`)
    if (loose.length > 15) console.log(`  · …and ${loose.length - 15} more`)
    console.log(
      KEEP_FREE
        ? '\n  Kept (--keep-free). These are standalone free pieces from loose files in _free/.'
        : '\n  These are standalone free pieces from loose files in _free/. If you sell free\n' +
            '  art as whole collections, they are leftovers and should go. --keep-free spares them.',
    )
  }

  if (!YES) {
    console.log(`\n${doomed.length} item(s) would be deleted. Nothing changed.`)
    console.log('Re-run with --yes to delete them' + (ASSETS ? '' : ', and --assets to drop their images too') + '.')
    console.log('Through npm the flag needs a `--` first:  npm run prune-orphans -- --yes')
    console.log('To see every one with its picture first:   npm run prune-orphans -- --review\n')
    return
  }

  console.log(`\nDeleting ${doomed.length} item(s)…`)
  await deleteIds(doomed.map((o) => o._id))

  if (ASSETS) {
    // Only assets nothing references at all — an image shared with a document
    // that is staying must survive.
    console.log('Deleting images nothing references…')
    const del = await client.delete({
      query:
        '*[_type in ["sanity.imageAsset", "sanity.fileAsset"] && count(*[references(^._id)]) == 0]',
    })
    console.log(`  ${del.results?.length ?? 0} asset(s) deleted`)
  } else {
    console.log('\nTheir images are still in the dataset. --assets removes the unreferenced ones.')
  }

  console.log('\n✓ Done. Run `npm run check-types` to confirm.\n')
}

main().catch((err) => explainSanityError(err, projectId, { didWork: YES }))
