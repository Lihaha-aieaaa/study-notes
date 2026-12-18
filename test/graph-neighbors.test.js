/**
 * t48: L2 (query scope) = 命中 + 一跳邻居.
 *
 * t45's gap: `notesForGraph()` only took LIKE matches, so searching a word showed
 * the edges *between the matches* and nothing about "what is next to it". Now the
 * query scope adds the direct neighbours (either direction), marks every node as
 * `hit` or `neighbor`, keeps the edges that cross between the two pieces, and
 * says exactly how much it cut — the cap (60) and the neighbour budget (30 nodes /
 * 200 edges) are bounds, never silent truncation.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { graphPayload } from '../src/graph-route.js'
import {
  GRAPH_NEIGHBOR_MAX_EDGES,
  GRAPH_NEIGHBOR_MAX_NODES,
  countNotes,
  notesForGraph,
} from '../src/notes.js'

const NOW = '2026-11-08T09:00:00.000Z'

/** A database with `spec` notes and `edges`; returns it plus helpers. */
function withGraph(spec, edges, body) {
  const db = openDatabase(':memory:')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS graph_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, from_note TEXT NOT NULL, to_note TEXT NOT NULL,
      basis TEXT NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL)`)
    for (const [index, entry] of spec.entries()) {
      insertNote(db, {
        id: entry.id,
        title: entry.title ?? `${entry.id}`,
        body: entry.body ?? '',
        tags: entry.tags ?? [],
        // Descending timestamps so "most recently updated first" equals
        // declaration order: the first 60 hits are the ones drawn.
        now: new Date(Date.parse(NOW) - index * 1000).toISOString(),
      })
    }
    const insertEdge = db.prepare(
      'INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    for (const [from, to] of edges) insertEdge.run(from, to, '同册顺序', 'model', NOW)
    return body({ db })
  } finally {
    db.close()
  }
}

/** 3 hits (`牛顿 …`) + neighbours on both sides of the edge direction. */
const HIT_SPEC = [
  { id: 'h1', title: '牛顿第一定律' },
  { id: 'h2', title: '牛顿第二定律' },
  { id: 'h3', title: '牛顿第三定律' },
  { id: 'n1', title: '惯性系' },
  { id: 'n2', title: '加速度' },
  { id: 'n3', title: '作用与反作用' },
  { id: 'far', title: '完全无关的一张笔记' },
]
const HIT_EDGES = [
  ['h1', 'n1'], // hit → neighbour
  ['n2', 'h2'], // neighbour → hit (the other direction counts too)
  ['h3', 'n3'], // hit → neighbour
  ['h1', 'h2'], // hit → hit (already drawn, must not double count)
  ['n1', 'far'], // two hops away: must NOT be pulled in
]

test('query scope = LIKE hits + their one-hop neighbours (both directions)', () => {
  withGraph(HIT_SPEC, HIT_EDGES, ({ db }) => {
    const result = notesForGraph(db, { query: '牛顿' })
    assert.deepEqual(
      result.notes.map((note) => `${note.id}:${note.role}`).sort(),
      ['h1:hit', 'h2:hit', 'h3:hit', 'n1:neighbor', 'n2:neighbor', 'n3:neighbor'],
    )
    assert.equal(result.hitCount, 3)
    assert.equal(result.neighborCount, 3)
    assert.equal(result.total, 6)
    // Two hops away stays out.
    assert.ok(!result.notes.some((note) => note.id === 'far'))
    assert.equal(result.hitsTotal, countNotes(db, { query: '牛顿' }))
    assert.equal(result.expansion.truncated, false)
  })
})

test('the payload marks hits and neighbours, and keeps the edges between the two pieces', () => {
  withGraph(HIT_SPEC, HIT_EDGES, ({ db }) => {
    const payload = graphPayload(db, undefined, { query: '牛顿' })
    const roles = new Map(payload.nodes.map((node) => [node.id, node.role]))
    assert.equal(roles.get('h1'), 'hit')
    assert.equal(roles.get('n1'), 'neighbor')
    // Explicit booleans so the UI does not have to infer from colour.
    assert.equal(payload.nodes.find((node) => node.id === 'h1').isHit, true)
    assert.equal(payload.nodes.find((node) => node.id === 'n1').isNeighbor, true)

    // Cross-piece edges survive: hit↔neighbour, neighbour→hit, hit↔hit.
    const drawn = new Set(payload.nodes.map((node) => node.id))
    const pairs = payload.edges.map((edge) => `${edge.from}→${edge.to}`).sort()
    assert.deepEqual(pairs, ['h1→h2', 'h1→n1', 'h3→n3', 'n2→h2'])
    for (const edge of payload.edges) assert.ok(drawn.has(edge.from) && drawn.has(edge.to))
    // The edge to the two-hop note is excluded (its far end is not drawn).
    assert.ok(!pairs.includes('n1→far'))
  })
})

test('query hits are complete unless a caller explicitly asks for a smaller result', () => {
  const notes = []
  for (let index = 1; index <= 80; index += 1) {
    notes.push({ id: `m${String(index).padStart(3, '0')}`, title: `牛顿 ${index}` })
  }
  withGraph(notes, [], ({ db }) => {
    const payload = graphPayload(db, undefined, { query: '牛顿' })
    assert.equal(payload.scope.counts.hits, 80)
    assert.equal(payload.scope.counts.neighbors, 0)
    assert.equal(payload.scope.counts.total, 80)
    assert.equal(payload.scope.counts.hitsTotal, 80)
    assert.equal(payload.scope.counts.hitsOmitted, 0)
    assert.match(payload.scope.note, /命中 80 张 · 邻居 0 张 · 合计 80 张/)

    const limited = graphPayload(db, undefined, { query: '牛顿', limit: 70 })
    assert.equal(limited.scope.counts.hits, 70)
    assert.equal(limited.scope.counts.hitsOmitted, 10)
    assert.match(limited.scope.note, /命中还有 10 张没画/)
  })
})

test('neighbour expansion is bounded, and a bound that bites is reported', () => {
  // One hit, more neighbours than the budget allows.
  const spec = [{ id: 'hub', title: '牛顿总论' }]
  const edges = []
  for (let index = 1; index <= GRAPH_NEIGHBOR_MAX_NODES + 12; index += 1) {
    const id = `x${String(index).padStart(3, '0')}`
    spec.push({ id, title: `邻居 ${index}` })
    edges.push(['hub', id])
  }
  withGraph(spec, edges, ({ db }) => {
    const result = notesForGraph(db, { query: '牛顿' })
    assert.equal(result.hitCount, 1)
    assert.equal(result.neighborCandidates, GRAPH_NEIGHBOR_MAX_NODES + 12)
    assert.equal(result.neighborCount, GRAPH_NEIGHBOR_MAX_NODES)
    assert.equal(result.neighborsOmitted, 12)
    assert.equal(result.expansion.truncated, true)
    assert.equal(result.expansion.reason, 'neighbor-budget')
    assert.match(result.expansion.note, /命中 1 张 \+ 一跳邻居 30 张（候选 42 张）/)
    assert.equal(result.expansion.maxNodes, GRAPH_NEIGHBOR_MAX_NODES)
    assert.equal(result.expansion.maxEdges, GRAPH_NEIGHBOR_MAX_EDGES)

    const payload = graphPayload(db, undefined, { query: '牛顿' })
    assert.match(payload.scope.note, /邻居还有 12 张没画/)
    assert.equal(payload.nodes.filter((node) => node.isNeighbor).length, GRAPH_NEIGHBOR_MAX_NODES)
  })
})

test('hits win over neighbours under an explicit limit', () => {
  // 58 hits + a hub with 20 neighbours: only 2 neighbour slots remain under 60.
  const spec = []
  const edges = []
  for (let index = 1; index <= 58; index += 1) {
    const id = `h${String(index).padStart(3, '0')}`
    spec.push({ id, title: `牛顿 ${index}` })
    if (index === 1) {
      for (let other = 1; other <= 20; other += 1) {
        const neighbour = `n${String(other).padStart(3, '0')}`
        if (!spec.some((entry) => entry.id === neighbour)) spec.push({ id: neighbour, title: `邻居 ${other}` })
        edges.push([id, neighbour])
      }
    }
  }
  withGraph(spec, edges, ({ db }) => {
    const result = notesForGraph(db, { query: '牛顿' }, { limit: 60 })
    assert.equal(result.hitCount, 58)
    assert.equal(result.neighborCount, 2, 'cap 里只剩 2 个位置给邻居')
    // `drawn` is what fits under the cap; `total` is the scope's full population
    // (58 hits + 20 neighbour candidates) — the two are reported separately.
    assert.equal(result.drawn, 60)
    assert.equal(result.total, 58 + 20)
    assert.equal(result.neighborsOmitted, 18)
    assert.equal(result.expansion.truncated, true)
  })
})

test('material/all scopes keep their shape and do not expand neighbours', () => {
  withGraph(HIT_SPEC, HIT_EDGES, ({ db }) => {
    const all = graphPayload(db)
    assert.equal(all.scope.counts.neighbors, 0)
    assert.ok(all.nodes.every((node) => node.role === 'hit'))
    assert.equal(all.nodes.length, HIT_SPEC.length)
    const material = graphPayload(db, undefined, { materialId: 'mat-none' })
    assert.equal(material.nodes.length, 0)
    assert.equal(material.scope.counts.hits, 0)
  })
})

test('500-note L2 measurement: hits + neighbours + edges, all counted', () => {
  // 500 notes: 120 hits (`探针`), 380 others. 100 edges: 40 hit↔hit, 30 hit↔other,
  // 30 between others (must not appear).
  const spec = []
  for (let index = 1; index <= 120; index += 1) spec.push({ id: `h${String(index).padStart(3, '0')}`, title: `探针 ${index}` })
  for (let index = 1; index <= 380; index += 1) spec.push({ id: `o${String(index).padStart(3, '0')}`, title: `其它 ${index}` })
  const edges = []
  for (let index = 0; index < 40; index += 1) edges.push([`h${String(index + 1).padStart(3, '0')}`, `h${String(index + 2).padStart(3, '0')}`])
  for (let index = 0; index < 30; index += 1) edges.push([`h${String(index + 1).padStart(3, '0')}`, `o${String(index + 1).padStart(3, '0')}`])
  for (let index = 0; index < 30; index += 1) edges.push([`o${String(index + 1).padStart(3, '0')}`, `o${String(index + 2).padStart(3, '0')}`])

  withGraph(spec, edges, ({ db }) => {
    const payload = graphPayload(db, undefined, { query: '探针' })
    const counts = payload.scope.counts
    assert.equal(counts.hitsTotal, 120)
    assert.equal(counts.hits, 120)
    assert.equal(counts.hitsOmitted, 0)
    assert.equal(counts.neighbors, 30)
    assert.equal(counts.total, 150)
    assert.equal(payload.nodes.length, 150)
    assert.match(payload.scope.note, /命中 120 张 · 邻居 30 张 · 合计 150 张/)
    // Edges between drawn hits survive; edges to undrawn notes do not appear.
    const drawn = new Set(payload.nodes.map((node) => node.id))
    for (const edge of payload.edges) assert.ok(drawn.has(edge.from) && drawn.has(edge.to))
    assert.ok(payload.edges.length > 0, '命中之间的边要画出来')

    // A narrower query shows hits + neighbours together, with the split visible.
    const narrow = graphPayload(db, undefined, { query: '探针 1' })
    assert.ok(narrow.scope.counts.hits > 0)
    assert.ok(
      narrow.scope.counts.neighbors > 0,
      `窄查询应该带出一跳邻居，实际 ${JSON.stringify(narrow.scope.counts)}`,
    )
    assert.equal(narrow.nodes.filter((node) => node.role === 'hit').length, narrow.scope.counts.hits)
    assert.equal(narrow.nodes.filter((node) => node.role === 'neighbor').length, narrow.scope.counts.neighbors)
  })
})

test('static guard: the neighbour budget is a constant, not a magic number', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'notes.js'), 'utf8')
  assert.match(source, /export const GRAPH_NEIGHBOR_MAX_NODES = \d+/)
  assert.match(source, /export const GRAPH_NEIGHBOR_MAX_EDGES = \d+/)
  const route = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'graph-route.js'), 'utf8')
  assert.doesNotMatch(route, /limit:\s*\d+/, '图谱路由里不许出现写死的 limit')
  assert.match(route, /GRAPH_NEIGHBOR_MAX_NODES/, '邻居上限必须引用常量')
})
