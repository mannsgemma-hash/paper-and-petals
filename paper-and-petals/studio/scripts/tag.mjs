// studio/scripts/tag.mjs
//
// Give every piece of art search tags ("flower", "ribbon", "modern", "gold"…),
// so the shop and the editor drawer can find pieces by what they show, not
// only by name. New pieces get tags from ingest; this fills in everything
// uploaded before tags existed.
//
// Claude looks at each piece's image (plus its name and description) through
// the Message Batches API — about half the normal price, and it can take from
// a few minutes to an hour. Only pieces with no tags are sent, so it is safe
// to run again: anything that failed is simply picked up next time.
//
// Safe by default: with no flag it only counts and shows what it WOULD do.
//
// Usage (from studio/):
//   npm run tag                      # preview: how many pieces, rough cost
//   npm run tag -- --yes --limit 20  # try it on 20 pieces first, check them in Studio
//   npm run tag -- --yes             # tag every untagged piece
//   npm run tag -- --yes --all       # re-tag everything (replaces existing tags)
//   npm run tag -- --effort medium   # Claude thinks harder (default low)
//
// On Windows PowerShell, both keys as for ingest:
//   $env:ANTHROPIC_API_KEY="sk-ant-…"
//   $env:SANITY_WRITE_TOKEN="sk…"

import Anthropic from '@anthropic-ai/sdk'
import { createClient } from '@sanity/client'
import { assertSanityToken, explainSanityError } from '../pipeline/lib/auth.mjs'
import { TAG_INSTRUCTION, cleanTags } from '../pipeline/lib/tags.mjs'

const argv = process.argv.slice(2)
const has = (f) => argv.includes(f)
const opt = (f) => {
  const i = argv.indexOf(f)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined
}
const YES = has('--yes')
const ALL = has('--all')
const LIMIT = opt('--limit') ? Number(opt('--limit')) : Infinity
// Same model ingest uses by default, so old and new pieces are tagged alike.
const MODEL = opt('--model') ?? 'claude-haiku-5-5'
// Thinking effort: tagging is a quick look at one picture, so `low`.
const EFFORT = opt('--effort') ?? 'low'
// Haiku 4.5 and older reject the effort setting, so `--model claude-haiku-4-5` still works.
const effortParam = /^claude-(haiku-4|3)/.test(MODEL) ? {} : { output_config: { effort: EFFORT } }
/** Batch requests per submission — results are saved after each. */
const CHUNK = 500
/** The image size sent: plenty to recognise a piece, cheap in tokens. */
const VISION_PX = 512

if (!['low', 'medium', 'high'].includes(EFFORT)) {
  console.error('--effort must be low, medium or high.')
  process.exit(1)
}
if (opt('--limit') && !(LIMIT > 0)) {
  console.error('--limit takes a number, e.g. --limit 20')
  process.exit(1)
}

const projectId = process.env.SANITY_PROJECT_ID || 'cv53e819'
const dataset = process.env.SANITY_DATASET || 'production'
const token = process.env.SANITY_WRITE_TOKEN
assertSanityToken(token, 'save the tags')
const sanity = createClient({ projectId, dataset, token, apiVersion: '2024-10-01', useCdn: false })

const QUERY = `*[_type == "item" && !(_id in path("drafts.**")) && defined(asset.asset)
  ${ALL ? '' : '&& count(coalesce(tags, [])) == 0'}] | order(_createdAt asc) {
  _id, name, category, description, "url": asset.asset->url
}`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Pull the first JSON object out of a reply (tolerates prose / code fences). */
function parseJson(message) {
  if (message.stop_reason === 'refusal') throw new Error('declined')
  if (message.stop_reason === 'max_tokens') throw new Error('cut off')
  const text = message.content.map((b) => (b.type === 'text' ? b.text : '')).join('')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < 0) throw new Error('no JSON in reply')
  return JSON.parse(text.slice(start, end + 1))
}

function params(item) {
  const context = [
    item.name && `Name: ${item.name}`,
    item.category && `Category: ${item.category}`,
    item.description && `Description: ${item.description}`,
  ]
    .filter(Boolean)
    .join('\n')
  return {
    model: MODEL,
    // Haiku 5.5's thinking counts here too — far more room than the tags need.
    max_tokens: 2000,
    ...effortParam,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'url', url: `${item.url}?w=${VISION_PX}&h=${VISION_PX}&fit=max&fm=png` },
          },
          {
            type: 'text',
            text:
              'This is one piece of artwork from a digital scrapbooking app.\n' +
              (context ? `${context}\n\n` : '\n') +
              'Trust the image over the text. Reply with ONLY a JSON object:\n' +
              `{ "tags": ${TAG_INSTRUCTION} }`,
          },
        ],
      },
    ],
  }
}

async function main() {
  let items
  try {
    items = await sanity.fetch(QUERY)
  } catch (err) {
    explainSanityError(err, projectId)
  }
  const todo = items.filter((i) => i.url).slice(0, LIMIT)

  if (todo.length === 0) {
    console.log(ALL ? 'No pieces with artwork found.' : 'Every piece already has tags — nothing to do.')
    return
  }

  // Rough: a 512px image plus the prompt is ~800 input tokens, ~300 out with
  // thinking; Haiku 5.5 in a batch is $0.05 / $0.25 per million. A guide only.
  const dollars = (todo.length * (800 * 0.05 + 300 * 0.25)) / 1e6
  console.log(
    `${todo.length} piece(s) to ${ALL ? 're-tag' : 'tag'} with ${MODEL} — roughly US$${Math.max(dollars, 0.01).toFixed(2)}.`,
  )
  for (const i of todo.slice(0, 5)) console.log(`  · ${i.name}  (${i.category ?? '—'})`)
  if (todo.length > 5) console.log(`  · …and ${todo.length - 5} more`)

  if (!YES) {
    console.log('\nNothing sent. Add --yes to tag them (try --limit 20 first).')
    return
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('\nMissing ANTHROPIC_API_KEY — the same key ingest uses.')
    process.exit(1)
  }
  const anthropic = new Anthropic()

  let tagged = 0
  let failed = 0
  for (let start = 0; start < todo.length; start += CHUNK) {
    const chunk = todo.slice(start, start + CHUNK)
    const label = `batch ${start / CHUNK + 1}/${Math.ceil(todo.length / CHUNK)}`
    // custom_id must be short and plain, so it's the index; map back by it.
    const byId = new Map(chunk.map((item, n) => [`t${start + n}`, item]))
    const batch = await anthropic.messages.batches.create({
      requests: [...byId].map(([custom_id, item]) => ({ custom_id, params: params(item) })),
    })
    console.log(`\n${label}: sent ${chunk.length} (${batch.id}) — waiting for results…`)

    let status = batch
    while (status.processing_status !== 'ended') {
      await sleep(20000)
      status = await anthropic.messages.batches.retrieve(batch.id)
      const c = status.request_counts ?? {}
      console.log(`  … ${status.processing_status}: ${c.succeeded ?? 0} done, ${c.errored ?? 0} errored`)
    }

    let tx = sanity.transaction()
    let pending = 0
    for await (const r of await anthropic.messages.batches.results(batch.id)) {
      const item = byId.get(r.custom_id)
      if (!item) continue
      if (r.result?.type !== 'succeeded') {
        failed++
        continue
      }
      let tags = []
      try {
        tags = cleanTags(parseJson(r.result.message).tags)
      } catch {
        /* unreadable reply — counted as failed below */
      }
      if (tags.length === 0) {
        failed++
        continue
      }
      tx = tx.patch(item._id, (p) => p.set({ tags }))
      pending++
      tagged++
      if (tagged <= 3 || tagged % 100 === 0) console.log(`  ${item.name}: ${tags.join(', ')}`)
    }
    if (pending > 0) await tx.commit()
    console.log(`${label}: saved tags for ${pending} piece(s).`)
  }

  console.log(
    `\n✓ Tagged ${tagged} piece(s).` +
      (failed ? ` ${failed} failed — run \`npm run tag -- --yes\` again to retry them.` : ''),
  )
  console.log('Check a few in Studio (each piece → Search tags); edit any that are off.')
}

main().catch((err) => {
  if (err instanceof Anthropic.AuthenticationError) {
    console.error('\nANTHROPIC_API_KEY was refused — check it at console.anthropic.com → API Keys.')
  } else if (err instanceof Anthropic.APIError) {
    console.error(`\nClaude API error ${err.status}: ${err.message}`)
  } else {
    console.error(`\n${err?.message ?? err}`)
  }
  process.exit(1)
})
