/**
 * Seed N notes into a study-notes data directory (evidence fixture).
 *
 * Each note gets a body with a **unique** marker word (`探针120` style) so the
 * search test can ask for the body of a note that sits past the old 100-row
 * ceiling. Uses the plugin's own `createNote()` — the same insert path the tool
 * uses — so the fixture cannot drift from production shapes.
 *
 *   node plugins/study-notes/scripts/seed-many-notes.mjs --data /tmp/sn-iso-data --count 150
 */
import path from 'node:path'

import { openDatabase } from '../src/db.js'
import { createNote } from '../src/notes.js'
import { ensureLayout, layout } from '../src/paths.js'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? fallback : process.argv[index + 1]
}

const dataDir = arg('data')
const count = Number(arg('count', '150'))
const materialId = arg('material', '')
const pageFrom = Number(arg('page-from', '8'))
const pageTo = Number(arg('page-to', '126'))
if (dataDir === undefined) {
  console.error('需要 --data <数据目录>')
  process.exit(2)
}

const paths = layout(dataDir)
ensureLayout(paths)
const db = openDatabase(paths.databaseFile)

let created = 0
const span = Math.max(1, pageTo - pageFrom)
for (let index = 1; index <= count; index += 1) {
  // Spread across the real book's page range so the notes land in its sections
  // (the graph's L0 folds by section).
  const page = pageFrom + (index % span)
  const marker = `探针${String(index).padStart(3, '0')}`
  // A body is required; the title deliberately does NOT contain the marker, so a
  // hit can only come from the body (which is the field the graph used to miss).
  createNote(db, {
    title: `第 ${index} 张 · 测序笔记（P.${page}）`,
    body: `${marker} 这一段的正文只出现在正文里，标题里没有这个词。用于验证检索能覆盖到第 ${index} 张。`,
    origin: index % 2 === 0 ? 'user' : 'model',
    source: { page, pageEnd: page, paraStart: 1, paraEnd: 1, materialId: materialId === '' ? null : materialId },
    push: false,
    now: new Date(Date.UTC(2026, 10, 8, 12, 0, index)).toISOString(),
  })
  created += 1
}
db.close()
console.log(JSON.stringify({ dataDir, created, sampleMarker: '探针120' }))
