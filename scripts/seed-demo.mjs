/**
 * Seed a data directory with one real textbook and a few notes, so the panel
 * can be looked at in an isolated profile without calling a model.
 *
 * This is evidence tooling, not runtime code: it is deliberately not in
 * `files` and not loaded by the plugin. Everything it writes goes through the
 * plugin's own modules (`registerMaterial`, `ingestMaterial`, `createNote`,
 * `saveQuizSet`), so the seeded rows are exactly the rows the UI would create.
 *
 * Usage:
 *   node plugins/study-notes/scripts/seed-demo.mjs --data /tmp/sn-data \
 *        [--pdf <path to a textbook>] [--pages 10,12,30] [--json]
 *
 * `--pages` pins the pages to turn into notes (useful for the graph demo: three
 * notes in three different chapters show gaps; the default picks three
 * consecutive-ish content pages).
 */
import fs from 'node:fs'
import path from 'node:path'

import { openDatabase } from '../src/db.js'
import { ingestMaterial } from '../src/ingest/index.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { linkByTag, linkSequence } from '../src/graph.js'
import { createNote, deriveTitle } from '../src/notes.js'
import { ensureLayout, layout } from '../src/paths.js'

const DEFAULTS = {
  data: '/tmp/study-notes-demo',
  pdf: path.resolve(
    process.cwd(),
    'ChinaTextbook/初中（五•四学制）/数学/人教版-人民教育出版社/八年级/义务教育教科书（五•四学制）·数学八年级下册.pdf',
  ),
}

function parseArgs(argv) {
  const out = { ...DEFAULTS }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--data') out.data = argv[++index]
    else if (arg === '--pdf') out.pdf = argv[++index]
    else if (arg === '--pages') out.pages = argv[++index]
    else if (arg === '--json') out.json = true
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
if (!fs.existsSync(args.pdf)) {
  console.error(`找不到教材：${args.pdf}`)
  process.exit(2)
}

const paths = ensureLayout(layout(args.data))
const db = openDatabase(paths.databaseFile)
const now = new Date().toISOString()

const material = registerMaterial(db, args.pdf, { now })
const parsed = ingestMaterial({
  filePath: args.pdf,
  paths: { assetsDir: paths.assetsDir, cacheDir: paths.cacheDir },
})
db.prepare(
  `UPDATE materials SET status = ?, page_count = ?, avg_chars_per_page = ?, parsed_at = ?, parsed_sha256 = ? WHERE id = ?`,
).run(parsed.status === 'scanned' ? 'scanned' : 'parsed', parsed.pageCount, parsed.avgCharsPerPage, now, parsed.sha256, material.id)

/**
 * Pick pages that have both usable text and at least one extracted figure —
 * that is the shape the panel needs to show (prose + figure card).
 */
const cjkCount = (text) => (String(text).match(/[\u4e00-\u9fff]/g) ?? []).length
const pinned = typeof args.pages === 'string' && args.pages !== ''
  ? args.pages.split(',').map((value) => Number(value.trim())).filter((value) => Number.isFinite(value) && value > 0)
  : []
const candidates = pinned.length > 0
  ? pinned
      .map((index) => parsed.pages.find((page) => page.index === index))
      .filter((page) => page !== undefined)
  : parsed.pages
      .filter((page) => page.index > 8)
      .filter((page) => cjkCount(page.text) >= 300 && (page.images ?? []).some((image) => image.ok === true))
      .slice(0, 3)
if (candidates.length === 0) {
  console.error('这本教材没有同时具备文字与可显示图页（可能全是扫描页）')
  process.exit(3)
}

const created = []
const chosen = pinned.length > 0 ? candidates : candidates.slice(0, 3)
for (const page of chosen) {
  const images = (page.images ?? []).filter((image) => image.ok === true).map((image) => image.url)
  // The extractor keeps unmapped glyph runs as punctuation (`!"#$%&'()*`,
  // the page's decorative header). They are real output, not a demo problem,
  // but a seeded note looks broken with them at the front, so drop leading
  // non-text runs per line — the Chinese text itself is untouched.
  const body = page.text
    .split('\n')
    .map((line) => line.replace(/^[^\u4e00-\u9fffA-Za-z0-9\[]+/, '').trim())
    .filter((line) => line.length >= 6)
    .join('\n')
    .slice(0, 900)
  if (body === '') continue
  const tags = ['数学', '八年级', `第${page.index}页`]
  const note = createNote(db, {
    title: `${deriveTitle(body)}（P.${page.index}）`,
    body,
    origin: 'model',
    tags,
    images,
    source: { materialId: material.id, path: args.pdf, page: page.index },
    now,
  })
  created.push(note)
}

// Link the notes the way `study_pipeline_run` does, so the 内容关系 view has
// real edges to draw (sequence = model, shared small tag groups = tag).
if (created.length > 1) {
  linkSequence(db, created.map((note) => note.id), { now })
  linkByTag(db, created.map((note) => ({ id: note.id, tags: note.tags })), { now })
}

const summary = {
  dataDir: paths.dataDir,
  materialId: material.id,
  title: material.title,
  format: material.format,
  pages: parsed.pageCount,
  figures: parsed.pages.reduce((sum, page) => sum + (page.images ?? []).filter((image) => image.ok === true).length, 0),
  notes: created.map((note) => ({ id: note.id, title: note.title, rev: note.rev, images: note.images, page: note.source.page })),
}
db.close()

if (args.json) console.log(JSON.stringify(summary, null, 2))
else {
  console.log(`已播种 ${summary.dataDir}`)
  console.log(`  资料：${summary.title}（${summary.format}，${summary.pages} 页，${summary.figures} 张图）`)
  for (const note of summary.notes) {
    console.log(`  note：${note.id} · ${note.title} · 第 ${note.rev} 版 · ${note.images.length} 图 · P.${note.page}`)
  }
}
