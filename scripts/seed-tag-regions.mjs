/**
 * Fixture for the graph UI (t54): nested tag regions, one multi-tag note, one
 * bare tag, and a handful of knowledge edges with anchors.
 *
 * Uses the plugin's own writers (`createNote`, `addEdge`) so the payload has the
 * shapes production produces.
 *
 *   node plugins/study-notes/scripts/seed-tag-regions.mjs --data /tmp/sn-t54-data --count 120
 */
import path from 'node:path'

import { openDatabase } from '../src/db.js'
import { addEdge } from '../src/graph-edges.js'
import { createNote } from '../src/notes.js'
import { ensureLayout, layout } from '../src/paths.js'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? fallback : process.argv[index + 1]
}

const dataDir = arg('data')
const count = Number(arg('count', '120'))
const materialId = arg('material', '')
if (dataDir === undefined) {
  console.error('需要 --data <数据目录>')
  process.exit(2)
}

const paths = layout(dataDir)
ensureLayout(paths)
const db = openDatabase(paths.databaseFile)

const SPACES = [
  ['统计力学/系综/微正则', '统计力学/系综/正则'],
  ['量子力学/波函数/演化'],
  ['热力学/第一定律'],
]

let created = 0
const ids = []
for (let index = 1; index <= count; index += 1) {
  const tags = SPACES[index % SPACES.length]
  const body = `探针${String(index).padStart(3, '0')} 的正文，用于分区图实证。`
  const note = createNote(db, {
    title: `第 ${index} 张 · ${tags[0].split('/').pop()}`,
    body,
    origin: index % 3 === 0 ? 'user' : 'model',
    tags,
    source: materialId === '' ? { page: 10 } : { materialId, page: 10 + (index % 100) },
    push: false,
    now: new Date(Date.UTC(2026, 10, 8, 12, 0, index)).toISOString(),
  })
  ids.push(note.id)
  created += 1
}

// One note wearing two group tags in the same space: the panel must list it and
// let the user choose instead of picking for them.
const multi = createNote(db, {
  title: '多 tag 待选：系综与正则',
  body: '探针multi 这张同时在两个分区 tag 下。',
  origin: 'model',
  tags: ['统计力学/系综/微正则', '统计力学/系综/正则'],
  source: materialId === '' ? { page: 30 } : { materialId, page: 30 },
  push: false,
  now: '2026-11-08T12:30:00.000Z',
})

// A bare tag (no `/`): search material only, never a region.
const bare = createNote(db, {
  title: '裸 tag：只作检索',
  body: '探针bare 带一个不带斜杠的 tag。',
  origin: 'model',
  tags: ['复习'],
  source: materialId === '' ? { page: 40 } : { materialId, page: 40 },
  push: false,
  now: '2026-11-08T12:31:00.000Z',
})

// Three knowledge edges with evidence + anchor, and one related edge that must
// stay hidden until the user asks for it.
const pageOf = (noteId) => db.prepare('SELECT source_page FROM notes WHERE id = ?').get(noteId)?.source_page ?? 10
const anchorFor = (noteId) => ({
  materialId: materialId === '' ? null : materialId,
  page: pageOf(noteId),
  paraStart: 1,
  paraEnd: 1,
})
// The graph draws the newest notes, so wire the edges among the *last* ones.
const tail = ids.slice(-6)
const edges = [
  { from: tail[5], to: tail[4], relation: 'prerequisite', evidence: '探针尾5 的推导要先用到探针尾4 的结论。' },
  { from: tail[4], to: tail[3], relation: 'derivation', evidence: '探针尾4 由探针尾3 推出。' },
  { from: tail[3], to: tail[2], relation: 'prerequisite', evidence: '探针尾3 依赖探针尾2 的定义。' },
  { from: tail[2], to: tail[1], relation: 'related', evidence: '探针尾2 与探针尾1 相关，但默认不画。' },
]
let edgeCount = 0
for (const edge of edges) {
  try {
    addEdge(db, {
      ...edge,
      origin: 'model',
      anchor: anchorFor(edge.from),
      materialId: materialId === '' ? null : materialId,
      batchId: 'seed-tag-regions',
      now: '2026-11-08T12:40:00.000Z',
    })
    edgeCount += 1
  } catch (error) {
    console.error(JSON.stringify({ edge: edge.relation, error: String(error.message).slice(0, 160) }))
  }
}
db.close()
console.log(JSON.stringify({ dataDir, created, multiTagNote: multi.id, bareTagNote: bare.id, edges: edgeCount }))
