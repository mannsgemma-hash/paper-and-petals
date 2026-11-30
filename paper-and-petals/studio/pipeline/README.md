# Art ingest pipeline

Turns a folder of finished artwork into reviewable Sanity drafts — processing,
metadata, and upload are automated; you only curate and publish.

```
finished art  →  remove bg + trim + resize  →  Claude writes metadata  →  Sanity drafts  →  you review & publish
```

## One-time setup (run on a machine that can reach Sanity + the Anthropic API)

```bash
cd studio
npm install
# optional, for non-transparent art (Midjourney etc.):
npm install @imgly/background-removal-node
```

Set credentials. This is a local content tool that runs wherever Node does —
typically the **PC** (the Mac is only needed for the iOS dev build). It makes
**outbound** HTTPS calls only (Sanity + Anthropic), so a firewall that blocks
Metro's LAN port won't affect it.

macOS / Linux (bash):

```bash
export ANTHROPIC_API_KEY=sk-ant-...
export SANITY_WRITE_TOKEN=sk...        # a write token from sanity.io/manage
# optional overrides (defaults shown):
# export SANITY_PROJECT_ID=cv53e819
# export SANITY_DATASET=production
```

Windows PowerShell (set for the session, then run):

```powershell
$env:ANTHROPIC_API_KEY="sk-ant-..."
$env:SANITY_WRITE_TOKEN="sk..."
npm run ingest
```

Windows cmd.exe:

```bat
set ANTHROPIC_API_KEY=sk-ant-...
set SANITY_WRITE_TOKEN=sk...
npm run ingest
```

## Folder convention

```
studio/incoming/
  The Edwardian Seed Merchant's Catalogue/   ← one folder = one collection
    prompts.md                               ← optional notes/prompts (context for naming)
    cover.png                                ← optional cover (otherwise the first piece)
    collection.json                          ← optional overrides (see below)
    Papers/                                  ← optional CATEGORY subfolders
      scrapbook-page-1.png
      teapots_split.png                      ← sheet → pieces + teapots.sheet.png
    Stickers/
    Frames/
  _free/                                     ← FREE content
    washi-sage.png                           ← a loose image = a standalone free item
    Spring Pastels/                          ← a FOLDER = a whole free collection
      Stickers/
```

Anything else starting with `_` (`_originals`, `_live`, `_not_using`,
`_unprocessed`, …) is ignored entirely, so it's a handy staging area.

**Free collections:** put the whole theme folder inside `_free/` and it becomes
a normal collection that happens to be free — same category subfolders, same
cover, shown in the shop with a FREE pill instead of a price. No `collection.json`
needed, and no App Store product is created for it. (Setting `"free": true` in
`collection.json` on a normal theme does the same thing.)

Art can sit **loose in the collection folder, in category subfolders, or both**.
A subfolder whose name matches a category *pins* that category — no guessing,
and one less thing for the model to get wrong. Recognised names (the app's own
categories, with `and`/`&`/bare-id variants all accepted):

| Folder | Category |
|---|---|
| Papers · Papers and Backgrounds | `papers` |
| Stickers | `stickers` |
| Tape and Fasteners | `tape` |
| Ephemera | `ephemera` |
| Frames and Containers | `frames` |
| Writing and Typography | `type` |
| Paint and Artistic | `paint` |
| Sewing and Fabric | `fabric` |
| Photos and Memory Keeping | `photos` |
| Decorative Details | `details` |
| Florals and Botanicals | `details` (retired — folds into decorative details) |

Names are matched loosely: an ordering prefix, underscores and `&` all fold away,
so `01_Papers`, `06_Tape_And_Fasteners` and `Photos & Memory Keeping` all match.

A subfolder that *isn't* a category still gets ingested — it just warns and lets
the model choose per item. Only one level deep is scanned; `_originals`, `_done`
and dot-folders are skipped. `npm run prep` walks the same subfolders.

`collection.json` (all fields optional — anything you set wins over the AI):

```json
{ "name": "Spring Meadow", "palette": "sage", "price": 5.99, "free": false, "whatYouGet": "…", "productId": "com.paperandpetals.collection.r2.spring_meadow" }
```

**`price` must be a bare number, not a string** — `5.99`, never `"5.99"`.
Sanity's content lake is schemaless, so a quoted number is stored as text and
the shop can't format it. Ingest coerces it now and says so when it does, and
`npm run check-types` reports anything already stored with the wrong type.

Firefly exports with transparency are used as-is; opaque art (e.g. Midjourney)
gets the background removed automatically if `@imgly/background-removal-node` is
installed.

## Run

```bash
npm run ingest                       # process everything → Sanity, LIVE
npm run ingest -- --dry-run          # process + metadata only → pipeline/out/, no upload (cheap test)
npm run ingest -- --model claude-opus-4-8   # higher-quality metadata (default: claude-haiku-5-5, pennies; `--effort medium` for more care)
npm run ingest -- --remove-bg        # force background removal even on transparent PNGs
npm run ingest -- --no-bg            # never remove background
npm run ingest -- --drafts           # park in Studio for review instead of going live
npm run ingest -- --force-upload     # re-process and re-upload art that's already there
npm run ingest -- --only "Victorian Rose"   # just this collection (see below)
```

### Re-doing one collection

Fixed one collection's art after an ingest? `--only` narrows the run to the
folders that match, so you don't re-walk the whole catalogue. It's repeatable,
takes comma-separated lists, and matching is loose — case, spaces, punctuation
and `01_` prefixes all fold away, and a partial name matches:

```bash
npm run prep   -- --only "Victorian Rose"            # re-cut just that collection
npm run prep   -- --only "Victorian Rose/Stickers"   # or just one category in it
npm run prep   -- --undo --yes --only "Victorian Rose"
npm run ingest -- --only "Victorian Rose"
```

A typo matches nothing, and both tools then stop and list what *is* there
rather than silently doing nothing.

**Re-ingesting does not remove the old pieces.** The app lists every published
item, not just the ones a collection references, so cut-outs from the previous
prep stay visible in the shop even once the collection points elsewhere. Ingest
warns when it spots them; `--prune` deletes them (both the published doc and any
draft of it):

```bash
npm run ingest -- --only "Victorian Rose" --prune
```

Nothing else is touched — only pieces that *this* collection used to contain and
no longer does.

## Tag-driven prep (`prep`) — the easy way

Skip the separate split/staging folders: drop raw art **straight into its
collection folder**, tag the filename with what it needs, and run one command.

| Filename | Meaning |
|---|---|
| `teapots_split.png` | a sheet of many elements — split into `teapots-01.png`, `-02.png`… |
| `splotches_splatter.png` | a sheet whose items shed detached specks — split by clustering (see below) |
| `old-letter_cut.png` | one element on a background — background removed → `old-letter.png` |
| anything untagged | already ready — left alone |

(Hyphens work too — `-split`, `-splatter`, `-cut`; case-insensitive. `_cluster`
is accepted as a synonym of `_splatter`.)

`_splatter` needs no flags: it carries its own `--core 300 --cluster 200`, and
an explicit flag still overrides. Name paint, glitter and flecked sheets that
way and the rest `_split`, and one `npm run prep` handles both correctly.

```bash
npm run prep                 # processes every tagged file under incoming/, in place
npm run prep -- --gap 12     # per-run overrides (same knobs as extract)
npm run prep -- --undo       # preview putting it all back
npm run prep -- --undo --yes # restore originals + delete the pieces they made
```

### Getting the split right

Two knobs decide whether items hold together and how sharp they stay.

**`--gap`** bridges thin breaks so one item doesn't shatter into several. The
default (`0`) only suits sheets where every item is one solid connected shape.
If an item has any detached part — a petal, a dangling tag, separate lettering —
those become their own "pieces". Raise the gap until the count matches what you
see on the page:

| Symptom | Fix |
|---|---|
| More pieces than items (things broken up) | raise `--gap` (try 12, then 24) |
| Fewer pieces than items (neighbours merged) | lower `--gap`, or raise `--alpha` to ~70 |
| Stray specks becoming pieces | raise `--min-size` |

`--gap` is measured against a 2400px baseline and scaled to the sheet, so each
run prints what it actually used (`gap≈15px` on a 3000px sheet from `--gap 12`).
To set that number directly instead, use `--gap-px`:

```bash
npm run prep -- --gap-px 13     # exactly 13 working pixels, no scaling
```

### Splatter sheets — when `--gap` can't work (`_splatter` / `--cluster`)

Some sheets have items that shed detached bits: paint splatter, flecks, loose
glitter. `--gap` cannot group those, and no value will — it grows *everything*
by the same amount, so a gap wide enough to reach an item's furthest speck also
welds neighbouring items together.

On a real "Paint and Artistic" sheet of 7 artworks, measured:

```
every stray speck sits within  71px  of its own artwork
the two closest artworks are   11px  apart
```

71 > 11, so there is no gap that separates them — the sweep bears that out,
going straight from 9 pieces to 6 with nothing at 7 in between.

`--cluster` solves it differently: blobs at least `--core` across are items,
anything smaller is a fragment, and each fragment joins the **nearest** item
within `--cluster`. Nearest-assignment is the part dilation lacks, so two items
11px apart still keep their own specks.

The easy way is to name the file for it — `splotches_splatter.png` — which
applies the settings below with no flags. To tune a run by hand:

```bash
npm run prep -- --only "<Theme>/Paint and Artistic" --cluster 200 --core 300
```

Both are measured against the same 2400px baseline as `--gap`, so they hold
whatever resolution the sheet is. On that sheet anything from `--core 200` to
`--core 400`, with `--cluster` anywhere from 100 to 500, gives exactly 7 pieces
and keeps 100% of the artwork — a wide window, where `--gap` had none at all.
Passing `--cluster` alone uses `--core 300`.

Pick `--core` to sit between your smallest real item and your largest speck,
and `--cluster` comfortably past the furthest speck. The run prints what it
used (`core≥141px, cluster≤94px`).

**`--max-edge`** (default `4000`) is the resolution the pieces are cut at, so it
sets the detail the art keeps **forever**. A 6-up page capped at 2400px yields
only ~800px pieces, which look soft in the editor. Raise it to match your source
art; it never enlarges past the original.

`--gap`, `--min-size` and `--pad` are measured against a 2400px baseline and
scaled to the working resolution, so changing `--max-edge` does **not** change
how items group. Each run prints the effective gap (`gap≈20px`) so you can see
what was actually applied.

**Iterating is safe:** `--undo --yes` puts the originals back and deletes only
the files that prep derived from them (`<base>-01…`, `<base>.sheet.*`), leaving
your other art alone. So you can re-split with different settings as often as
you like.

Pieces land in the **same collection folder**; originals are moved to
`incoming/_originals/` (kept, never deleted; ingest ignores that folder). If you
forget to prep, ingest refuses tagged files with a warning rather than uploading
a whole sheet as one item. Default split gap is **0** (tuned for grid sheets) —
raise it if one item breaks into pieces.

### Printable pages (`.sheet`) — what buyers download

When `prep` splits a sheet it also keeps the whole page beside the pieces as
`<base>.sheet.png`. Ingest never treats that as an item; instead it becomes the
**print asset for every piece cut from it**. So a 6-up fussy-cut page gives six
placeable cut-outs in the app, while **Download** hands the buyer the full
printable page — the thing you actually want to print and cut by hand.

```
incoming/Victorian Rose/
  teapots_split.png        ← you drop this in
  → teapots-01.png … -06.png   ← 6 placeable cut-outs (background already removed)
  → teapots.sheet.png          ← the full page; what Download gives you
```

Downloads de-duplicate by page, so a 12-piece collection made of two sheets
zips as **two pages**, not twelve copies. Anything without a sheet (a one-off
`_cut` piece, already-ready art) still prints as itself, so mixed collections
work unchanged. To ship a differently-laid-out print page than the one you cut
from, just drop in your own `<base>.sheet.png`.

## Background removal & sheet splitting (`extract`)

A prep tool for before ingest. Two modes:

```bash
# Just remove backgrounds for a folder (or one file) → transparent PNGs
node pipeline/extract.mjs ./raw --out ./cutouts

# Split a sheet of many elements into individual cut-out items
node pipeline/extract.mjs ./sheets/spring-stickers.png --split --out "./incoming/Spring Meadow"
```

`--split` removes the background, finds each separated blob of artwork, and saves
it as its own transparent PNG (`spring-stickers-01.png`, `-02.png`, …). Ideal for
sticker sheets / contact-sheet generations where items don't touch.

Useful options: `--gap <px>` bridges thin breaks so one item doesn't split in two
(default 4; raise if a flower loses a petal); `--min-size <px>` drops specks
(default 28); `--pad <px>` adds breathing room (default 12); `--remove-bg` /
`--no-bg` force or skip removal; `--max-edge <px>` caps working resolution
(default 2400). Items that physically overlap merge into one piece — separate
them on the page, or raise `--min-size` and re-run.

Output naming is top-to-bottom, left-to-right. Then just rename the output folder
into `incoming/` and run `npm run ingest`. (Needs `@imgly/background-removal-node`
installed for opaque art; transparent input is used as-is.)

## Store product ids

Every collection gets its App Store / Play product id **pinned into Sanity** on
ingest, so the app and `scripts/asc-iap-sync` both use the exact same string:

```
com.paperandpetals.collection.<series>.<collection-slug-with-underscores>
e.g.  com.paperandpetals.collection.r2.victorian_rose
```

**App Store product ids can never be reused** — not even after deleting the
product. So if you wipe the catalogue and rebuild it, reusing a collection name
would collide with a burned id. The `<series>` token (`r2`) exists for exactly
that: bump `PP_PRODUCT_SERIES` (and `COLLECTION_SERIES` in
`src/lib/revenuecat.ts`) and every id changes at once. Ids from earlier series
still resolve on restore, so nothing breaks.

```bash
PP_PRODUCT_SERIES=r3 npm run ingest    # after another full wipe
```

An explicit id always wins, and a re-run never clobbers one you set by hand:
put `"productId": "com.paperandpetals.collection.r2.my_id"` in `collection.json`,
or edit the **Store product ID** field in Sanity Studio.

## Checking the data (`check-types`)

```bash
npm run check-types
```

Read-only, needs no token. It reports two things: any document whose fields
aren't the type the app expects, and any item no collection points at —
re-prepping a sheet gives its pieces new content hashes and so new documents,
while the previous run's stay published, holding their image assets. Reports
any document whose fields aren't the type the app expects — the shop formats `price` as a number, so one stored as
the string `"5.99"` used to take the whole screen down. The app coerces these
at read time now, so a bad value degrades instead of crashing, but fixing it
keeps the displayed price honest. Run it after an ingest.

## Deleting strays (`prune-orphans`)

```bash
npm run prune-orphans                 # list, delete nothing
npm run prune-orphans -- --yes        # delete them
npm run prune-orphans -- --yes --assets   # and drop the images they held
```

Deletes every item no collection points at. The catalogue is sold as
collections, so such an item is invisible in the shop — **except** to Studio
subscribers, who see every item there is, and for anything flagged `free`,
which shows in the shop's free grid regardless. They aren't merely untidy.

They accumulate on their own: re-cutting a sheet gives its pieces new content
hashes and so new documents, while the previous run's stay published. Ingest's
`--prune` clears those for a collection it re-processes, which is no help once
the art has been moved out of `incoming/` — this is the sweep for that case.

It lists before it deletes, and deletes exactly what it listed, by id. Loose
pieces under `_free/` are shown separately, since being in no collection is
normal for them; `--keep-free` spares them.

## Review & publish

With `--drafts`, everything lands as `drafts.*`, invisible to the app. Open `npm run dev`
(Sanity Studio), skim the new items + collection (fix any tone/price/name), then
**Publish**. Publish the member items before (or together with) the collection so
its references resolve. Covers/art that fail to upload fall back to the glyph in
the app, so a missing image never breaks the page.

Studio has no "publish all", so to publish a whole ingest at once:

```bash
npm run publish-drafts                      # counts only, changes nothing
npm run publish-drafts -- --yes             # publish every draft
npm run publish-drafts -- --yes --type collection   # just one type
```

It publishes **items before collections**, so a collection never goes live
pointing at pieces that aren't published yet.

Ingest writes live documents by default, so this is only for a batch you want
to look over first.

## Re-runs are cheap

A re-run skips art that is already in Sanity. Item ids carry the artwork's
content hash, so a matching document means those exact pixels are up with both
their assets — there is nothing to redo. That matters more than the metadata
cache: resizing each piece twice and uploading both copies is what made a
re-run slow, and on a few thousand items it was thousands of multi-megabyte
transfers for art that never moved.

```
3245 item(s) already in Sanity — unchanged art will be skipped.
  • a_die-cut_sticker_….png
    · already in Sanity — skipped (--force-upload to redo)
```

So you can leave finished collections in `incoming/` rather than shuffling them
into a staging folder — a re-run barely touches them. Move a folder out only
when you want it gone from the pipeline; ingest never deletes, so anything
already uploaded stays live either way.

`--force-upload` redoes everything, for when the art is byte-identical but
something else changed — a raised `PP_MAX_DIM`, say.

## Cost

Metadata is generated per image. On Haiku 4.5 that's a fraction of a cent each;
a 40-piece pack is a few cents. Use `--dry-run` to eyeball the metadata before
spending anything on uploads.

## Notes

- `--dry-run` needs only `ANTHROPIC_API_KEY`; uploading needs `SANITY_WRITE_TOKEN`.
- This is a local tool. In a restricted/cloud environment, allowlist
  `*.api.sanity.io` and `api.anthropic.com` first.
- The vocab (categories, tones) is kept in sync with `src/data/shop.ts` and the
  Sanity schemas — update `brand-voice.md` and the enums in `ingest.mjs` if those change.
