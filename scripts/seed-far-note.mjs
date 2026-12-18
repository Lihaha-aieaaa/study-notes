/**
 * t69: a note that only the Host can find.
 *
 * 2000 notes; exactly one carries the marker word, and it is created **last** so
 * it sits at the far end of the dataset (by id/updated_at the seeding order is
 * increasing, so the local 500-row index would not have reached it).
 *
 *   node plugins/study-notes/scripts/seed-many-notes.mjs --data … --count 1999
 *   node plugins/study-notes/scripts/seed-far-note.mjs --data … --material …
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
const materialId = arg('material', '')
if (dataDir === undefined) {
  console.error('需要 --data <数据目录>')
  process.exit(2)
}

export const FAR_MARKER = '百里挑一的锚词'

const paths = layout(dataDir)
ensureLayout(paths)
const db = openDatabase(paths.databaseFile)

// Give the marker note the OLDEST timestamp of all, so it is the last row any
// "newest 500" index could ever reach.
const note = createNote(db, {
  title: '第 1500 张 · 只在远端出现的那一条',
  body: `${FAR_MARKER} 只出现在这一张的正文里，别的 note 都没有。`,
  origin: 'model',
  tags: ['统计力学/系综/微正则'],
  source: materialId === '' ? { page: 42 } : { materialId, page: 42 },
  push: false,
  now: '2026-01-01T00:00:00.000Z',
})
const count = db.prepare('SELECT COUNT(*) AS n FROM notes').get().n
db.close()
console.log(JSON.stringify({ dataDir, farNote: note.id, marker: FAR_MARKER, notes: count }))
