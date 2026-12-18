/** A graph draws the entire requested scope by default. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { createGraphHandler, graphPayload, seeAllUrl } from '../src/graph-route.js'
import { GRAPH_SCOPES, countNotes, graphScope, notesForGraph } from '../src/notes.js'

const NOW = '2026-11-08T10:00:00.000Z'

/**
 * A library of `spec` notes: `[{ count, materialId, titlePrefix }]`.
 *
 * @param {{ count: number, materialId?: string, titlePrefix?: string, titleSuffix?: string }[]} spec
 * @param {(ctx: { db: any }) => Promise<void>} body
 */
async function withLibrary(spec, body) {
  const db = openDatabase(':memory:')
  try {
    let index = 0
    for (const group of spec) {
      for (let offset = 0; offset < group.count; offset += 1) {
        index += 1
        const id = `n${String(index).padStart(3, '0')}`
        insertNote(db, {
          id,
          title: `${group.titlePrefix ?? 'note'} ${index}${group.titleSuffix ?? ''}`,
          body: `${group.titlePrefix ?? 'note'} 的正文 ${index}`,
          sourceMaterialId: group.materialId,
          tags: group.tags ?? (group.materialId ? [`资料${group.materialId}`] : []),
          now: NOW,
        })
      }
    }
    await body({ db })
  } finally {
    db.close()
  }
}

/** 500 notes: 120 in mat-a, 373 in mat-b, and 7 in mat-c (small scope). */
const LARGE = [
  { count: 120, materialId: 'mat-a', titlePrefix: '电磁感应' },
  { count: 373, materialId: 'mat-b', titlePrefix: '牛顿' },
  { count: 7, materialId: 'mat-c', titlePrefix: '密度' },
]

test('500 notes, default scope includes an old note and its edge', async () => {
  await withLibrary(LARGE, async ({ db }) => {
    db.prepare('INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('n001', 'n500', '模型证据', 'model', NOW)
    const payload = graphPayload(db)
    assert.equal(payload.ok, true)
    assert.equal(payload.scope.kind, GRAPH_SCOPES.ALL)
    assert.equal(payload.scope.total, 500)
    assert.equal(payload.scope.drawn, 500)
    assert.equal(payload.nodes.length, 500)
    assert.equal(payload.scope.omitted, 0)
    assert.ok(payload.edges.some(({ from, to }) => from === 'n001' && to === 'n500'))
    assert.equal(payload.seeAll.url, '/study-notes/note')
    assert.equal(payload.seeAll.total, 500)
    assert.equal(payload.stats.omitted, 0)

    const limited = graphPayload(db, undefined, { limit: 80 })
    assert.equal(limited.scope.drawn, 80)
    assert.equal(limited.scope.omitted, 420)
    assert.equal(limited.edges.length, 0)
  })
})

test('a subject larger than the former cap keeps old members and their neighbours', async () => {
  await withLibrary([{ count: 85, tags: ['核物理/结构'] }, { count: 1, tags: ['粒子物理/衰变'] }], ({ db }) => {
    db.prepare('INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('n085', 'n086', '模型证据', 'model', NOW)
    const payload = graphPayload(db, undefined, { roots: '核物理' })
    assert.equal(payload.scope.counts.hits, 85)
    assert.equal(payload.scope.counts.neighbors, 1)
    assert.equal(payload.scope.omitted, 0)
    assert.ok(payload.nodes.some(node => node.id === 'n086' && node.outsideScope))
    assert.ok(payload.edges.some(({ from, to }) => from === 'n085' && to === 'n086'))
  })
})

test('scope=material draws that book only, and a small book fits with nothing omitted', async () => {
  await withLibrary(LARGE, async ({ db }) => {
    const big = graphPayload(db, undefined, { materialId: 'mat-a' })
    assert.equal(big.scope.kind, GRAPH_SCOPES.MATERIAL)
    assert.equal(big.scope.total, 120)
    assert.equal(big.scope.drawn, 120)
    assert.equal(big.scope.omitted, 0)
    assert.match(big.scope.label, /当前资料/)
    assert.match(big.seeAll.url, /^\/study-notes\/note\?order=reading&materialId=mat-a$/)
    // Every drawn node really belongs to that material — no bleed from the rest.
    for (const node of big.nodes) assert.ok(node.id.startsWith('n'), node.id)
    const drawnIds = new Set(big.nodes.map((node) => node.id))
    const expected = db.prepare('SELECT id FROM notes WHERE source_material_id = ? ORDER BY updated_at DESC, id DESC')
      .all('mat-a')
      .map((row) => row.id)
    assert.deepEqual([...drawnIds].sort(), expected.sort())

    const small = graphPayload(db, undefined, { materialId: 'mat-c' })
    assert.equal(small.scope.total, 7)
    assert.equal(small.scope.drawn, 7)
    assert.equal(small.scope.omitted, 0)
    assert.match(small.scope.note, /没有图外的/)
  })
})

test('scope=query draws the matching notes only, and counts what is outside', async () => {
  await withLibrary(LARGE, async ({ db }) => {
    const payload = graphPayload(db, undefined, { query: '牛顿' })
    assert.equal(payload.scope.kind, GRAPH_SCOPES.QUERY)
    assert.equal(payload.scope.total, 373, '命中数与 countNotes 一致')
    assert.equal(payload.scope.total, countNotes(db, { query: '牛顿' }))
    assert.equal(payload.scope.drawn, 373)
    assert.equal(payload.scope.omitted, 0)
    assert.match(payload.scope.label, /当前筛选「牛顿」/)
    assert.match(payload.seeAll.url, /^\/study-notes\/note\?query=/)

    // A narrow query fits entirely — the graph then draws all of it.
    const narrow = graphPayload(db, undefined, { query: '密度' })
    assert.equal(narrow.scope.total, 7)
    assert.equal(narrow.scope.drawn, 7)
    assert.equal(narrow.scope.omitted, 0)
  })
})

test('switching scope refetches: every call matches the library, never the previous scope', async () => {
  await withLibrary(LARGE, async ({ db }) => {
    const sequence = [
      { request: {}, total: 500 },
      { request: { materialId: 'mat-a' }, total: 120 },
      { request: { materialId: 'mat-b' }, total: 373 },
      { request: { query: '密度' }, total: 7 },
      { request: {}, total: 500 },
    ]
    for (const step of sequence) {
      const payload = graphPayload(db, undefined, step.request)
      assert.equal(payload.scope.total, step.total, `scope ${JSON.stringify(step.request)} 的总数`)
      assert.equal(payload.scope.total, countNotes(db, {
        query: step.request.query ?? '',
        sourceMaterialId: step.request.materialId ?? '',
      }))
      assert.equal(payload.nodes.length, payload.scope.drawn)
      // No leftovers from the previous call: every node is inside this scope.
      if (step.request.materialId !== undefined) {
        const allowed = new Set(
          db.prepare('SELECT id FROM notes WHERE source_material_id = ?').all(step.request.materialId).map((row) => row.id),
        )
        for (const node of payload.nodes) assert.ok(allowed.has(node.id), `${node.id} 不在本次范围里`)
      }
    }

    // The HTTP route reads the scope from the query string on every request.
    const handler = createGraphHandler({ db })
    const call = async (url) => {
      const chunks = []
      const req = { method: 'GET', url, headers: {} }
      const res = {
        statusCode: 0,
        headers: {},
        setHeader(name, value) { this.headers[name] = value },
        writeHead(code) { this.statusCode = code },
        end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)) },
        write(chunk) { if (chunk) chunks.push(Buffer.from(chunk)) },
        on() {},
      }
      await handler(req, res)
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    }
    const byMaterial = await call('/study-notes/graph?materialId=mat-a')
    assert.equal(byMaterial.scope.kind, GRAPH_SCOPES.MATERIAL)
    assert.equal(byMaterial.scope.total, 120)
    const byQuery = await call('/study-notes/graph?query=%E5%AF%86%E5%BA%A6')
    assert.equal(byQuery.scope.kind, GRAPH_SCOPES.QUERY)
    assert.equal(byQuery.scope.total, 7)
    const defaultView = await call('/study-notes/graph')
    assert.equal(defaultView.scope.total, 500)
  })
})

test('edges only connect nodes that are actually drawn', async () => {
  await withLibrary([{ count: 5, materialId: 'mat-x' }], async ({ db }) => {
    const insertEdge = (from, to) => db
      .prepare('INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(from, to, '同册顺序', 'tag', NOW)
    insertEdge('n001', 'n002')
    insertEdge('n002', 'n003')
    const payload = graphPayload(db, undefined, { materialId: 'mat-x' })
    assert.equal(payload.nodes.length, 5)
    assert.equal(payload.edges.length, 2)
    // A note outside the scope keeps its edges out of the drawing.
    assert.deepEqual(notesForGraph(db, { materialId: 'mat-nope' }).notes, [])
    assert.equal(graphPayload(db, undefined, { materialId: 'mat-nope' }).edges.length, 0)
  })
})

const SUBJECTS = [
  { count: 1, tags: ['凝聚态'] },
  { count: 1, tags: ['凝聚态 / 能带', '天体/共同'], titlePrefix: '能带' },
  { count: 1, tags: ['凝聚态物理/别名'] },
  { count: 2, tags: ['天体/辐射'] },
]

test('roots match a tag or slash descendant exactly, including multiple roots in id order', async () => {
  await withLibrary(SUBJECTS, ({ db }) => {
    const single = graphPayload(db, undefined, { roots: [' 凝聚态 ', '', '凝聚态'] })
    assert.deepEqual(single.scope.roots, ['凝聚态'])
    assert.deepEqual(single.nodes.map(({ id }) => id), ['n001', 'n002'])
    assert.deepEqual(single.availableRoots.slice().sort(), ['凝聚态', '凝聚态物理', '天体'].sort())
    assert.ok(!single.grouping.regions.some((region) => region.label === '天体'))
    const multi = graphPayload(db, undefined, { roots: '凝聚态,天体' })
    assert.deepEqual(multi.scope.roots, ['凝聚态', '天体'])
    assert.deepEqual(multi.nodes.map(({ id }) => id), ['n001', 'n002', 'n004', 'n005'])
    assert.deepEqual(graphScope({ query: '能带', roots: ['天体'] }).roots, [])
    assert.equal(graphScope({ materialId: 'm', roots: '天体' }).kind, GRAPH_SCOPES.MATERIAL)
  })
})

test('chapter tags stay available for chapter grouping without creating subject choices', async () => {
  await withLibrary([{ count: 1, tags: ['week3', '章节/第三章/3.2', 'subject/week3'] }], ({ db }) => {
    const payload = graphPayload(db, undefined, { groupBy: 'chapter' })
    assert.deepEqual(payload.availableRoots, ['subject'])
    assert.ok(payload.grouping.regions.some((region) => region.level === 2 && region.label === 'week3'))
    assert.equal(graphPayload(db, undefined, { roots: 'week3' }).scope.drawn, 1)
  })
})

test('only directly connected outsiders are marked and kept out of partitions', async () => {
  await withLibrary(SUBJECTS, ({ db }) => {
    const insertEdge = db.prepare('INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at) VALUES (?, ?, ?, ?, ?)')
    insertEdge.run('n004', 'n002', '模型证据', 'model', NOW)
    insertEdge.run('n004', 'n005', '模型证据', 'model', NOW)
    insertEdge.run('n001', 'n002', '模型证据', 'model', NOW)
    const single = graphPayload(db, undefined, { roots: '凝聚态' })
    assert.deepEqual(single.nodes.map(({ id, outsideScope }) => [id, outsideScope === true]),
      [['n001', false], ['n002', false], ['n004', true]])
    assert.ok(single.edges.some(({ from, to }) => from === 'n004' && to === 'n002'))
    assert.ok(!single.grouping.regions.some((region) => region.notes.includes('n004')))
    assert.ok(!single.views.chapter.nodes.some((node) => node.noteId === 'n004'))
    assert.equal(single.scope.counts.neighbors, 1)
    const multi = graphPayload(db, undefined, { roots: '凝聚态,天体' })
    assert.ok(multi.nodes.every((node) => node.outsideScope !== true))
    assert.ok(multi.edges.some(({ from, to }) => from === 'n004' && to === 'n002'))
    const capped = graphPayload(db, undefined, { roots: '凝聚态', limit: 1 })
    assert.deepEqual(capped.nodes.map(({ id }) => id), ['n001'])
    assert.equal(capped.scope.counts.neighborCandidates, 0, 'an omitted hit is still in scope')
  })
})

test('empty roots are identical to the default graph', async () => {
  await withLibrary(SUBJECTS, ({ db }) => {
    const ordinary = graphPayload(db)
    assert.equal(ordinary.scope.kind, GRAPH_SCOPES.ALL)
    assert.deepEqual(ordinary.scope.roots, [])
    assert.deepEqual(graphPayload(db, undefined, { roots: ' , ' }), ordinary)
  })
})

test('HTTP roots scope reports the requested roots even with zero notes', async () => {
  await withLibrary(SUBJECTS, async ({ db }) => {
    const chunks = []
    await createGraphHandler({ db })(
      { method: 'GET', url: '/study-notes/graph?roots=' + encodeURIComponent('不存在'), headers: {} },
      { writeHead() {}, end(chunk) { chunks.push(Buffer.from(chunk)) } },
    )
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    assert.deepEqual(payload.scope.roots, ['不存在'])
    assert.equal(payload.scope.kind, GRAPH_SCOPES.ROOTS)
    assert.equal(payload.scope.drawn, 0)
    assert.match(payload.scope.note, /不存在.*没有笔记/)
    assert.deepEqual(payload.nodes, [])
  })
})

test('the route can carry a root containing a comma without splitting the label', async () => {
  await withLibrary([{ count: 1, tags: ['a,b/实验'] }], async ({ db }) => {
    const chunks = []
    await createGraphHandler({ db })(
      { method: 'GET', url: '/study-notes/graph?roots%5B%5D=a%2Cb', headers: {} },
      { writeHead() {}, end(chunk) { chunks.push(Buffer.from(chunk)) } },
    )
    const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    assert.deepEqual(payload.scope.roots, ['a,b'])
    assert.deepEqual(payload.nodes.map(({ id }) => id), ['n001'])
  })
})

test('static: the graph never hard-codes a node limit, and the scope has one source', () => {
  const routeDir = path.resolve(import.meta.dirname, '..', 'src')
  const route = fs.readFileSync(path.join(routeDir, 'graph-route.js'), 'utf8')
  assert.doesNotMatch(route, /limit:\s*\d+/, '图谱路由里不许出现写死的 limit 数字')
  assert.match(route, /notesForGraph\(/, '取数必须走 notesForGraph（按范围）')
  assert.match(route, /from '\.\/notes\.js'/, '范围与上限从 notes.js 取')
  assert.doesNotMatch(route, /GRAPH_NODE_LIMIT/, '图谱不再有默认张数上限')

  const notes = fs.readFileSync(path.join(routeDir, 'notes.js'), 'utf8')
  assert.doesNotMatch(notes, /GRAPH_NODE_LIMIT/, '取数入口不再有默认张数上限')
  assert.match(notes, /export function notesForGraph/, '按范围取数要有唯一入口')
  assert.match(notes, /export function graphScope/, '范围解析要有唯一入口')

  // `seeAllUrl` is the single builder of the "go look at the list" link.
  assert.equal(seeAllUrl({ kind: GRAPH_SCOPES.ALL, materialId: '', query: '' }), '/study-notes/note')
  assert.match(seeAllUrl({ kind: GRAPH_SCOPES.QUERY, materialId: '', query: 'a b' }), /query=a%20b/)
})
