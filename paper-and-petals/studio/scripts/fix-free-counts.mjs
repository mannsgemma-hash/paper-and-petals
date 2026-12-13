// studio/scripts/fix-free-counts.mjs
//
// After split-free: the 5 slimmed free collections' "What you get" text still
// quotes their old piece count. This swaps the old number for the new one.
//
//   node scripts/fix-free-counts.mjs          # preview: old → new text, change nothing
//   node scripts/fix-free-counts.mjs --yes    # write it (needs SANITY_WRITE_TOKEN)
//
// Only a standalone number equal to the old count is replaced ("178 pieces" →
// "30 pieces"). Anything it can't find is printed for you to edit by hand.

import { createClient } from '@sanity/client'
import { assertSanityToken, explainSanityError } from '../pipeline/lib/auth.mjs'

const projectId = process.env.SANITY_PROJECT_ID || 'cv53e819'
const dataset = process.env.SANITY_DATASET || 'production'
const token = process.env.SANITY_WRITE_TOKEN
const YES = process.argv.includes('--yes')
if (YES) assertSanityToken(token, 'update the descriptions')

/** Counts before the split, from the 2026-12-13 snapshot. */
const OLD = {
  'Spring Pastels': 178,
  'Romantic Vintage': 160,
  "The Victorian Apiarist's Honey Ledger": 111,
  "The Victorian Umbrella Maker's Rainy Workshop": 81,
  "The Edwardian Seed Merchant's Catalogue": 74,
}

const client = createClient({ projectId, dataset, token, apiVersion: '2024-10-01', useCdn: false })

async function main() {
  const cols = await client.fetch(
    `*[_type == "collection" && free == true && !(_id in path("drafts.**")) && name in $names]{_id, name, whatYouGet, "n": count(items)}`,
    { names: Object.keys(OLD) },
  )
  const changes = []
  for (const c of cols) {
    const old = OLD[c.name]
    const text = c.whatYouGet ?? ''
    const re = new RegExp(`(?<![\\d.,])${old}(?![\\d.,]?\\d)`, 'g')
    console.log(`── ${c.name} (now ${c.n} pieces)`)
    console.log(`   now:  ${text || '(empty)'}`)
    if (!re.test(text)) {
      console.log(`   ! "${old}" not found — edit this one by hand.\n`)
      continue
    }
    const next = text.replace(re, String(c.n))
    console.log(`   new:  ${next}\n`)
    changes.push({ id: c._id, next })
  }
  if (!YES) {
    console.log(`${changes.length} would change. Nothing changed. Re-run with --yes to save.\n`)
    return
  }
  let tx = client.transaction()
  for (const ch of changes) tx = tx.patch(ch.id, (p) => p.set({ whatYouGet: ch.next }))
  if (changes.length) await tx.commit()
  console.log(`✓ Updated ${changes.length} description(s).\n`)
}

main().catch((err) => {
  if (err?.statusCode) explainSanityError(err, projectId)
  else console.error(err)
  process.exit(1)
})
