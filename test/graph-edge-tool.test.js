/**
 * t46: typed edges + the `study_graph_edge` tool.
 *
 * Contract points under test:
 *  - four relation types exist and are the only legal values (DB CHECK + module);
 *  - `add` requires from/to/relation/**evidence** (empty evidence is refused);
 *  - every mutation is tagged with a batch id, and one batch can be undone as a
 *    unit (the `edge_ops` log is replayable, append-only);
 *  - adding an edge that would close a cycle is refused **and names the nodes**;
 *  - every write is read back, and a mismatch is an error, not a success story.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SCHEMA_VERSION, insertNote, openDatabase } from '../src/db.js'
import { RELATION_TYPES, addEdge, listEdges, undoBatch } from '../src/graph-edges.js'
import { createToolDefinitions } from '../src/tools/index.js'

const NOW = '2026-11-08T10:00:00.000Z'

/**
 * A database with `notes` notes and the edge tool bound to a fixed clock.
 *
 * @param {string[]} notes
 * @param {(ctx: { db: any, run: (args: object) => Promise<any>, raw: any }) => Promise<void>} body
 */
async function withEdges(notes, body) {
  const db = openDatabase(':memory:')
  try {
    for (const id of notes) insertNote(db, { id, title: `笔记 ${id}`, now: NOW })
    const definitions = createToolDefinitions({ db, confirmPrerequisite: async () => true, paths: {}, selections: {}, now: () => NOW })
    const tool = definitions.find((definition) => definition.name === 'study_graph_edge')
    assert.ok(tool, 'study_graph_edge 必须注册')
    await body({
      db,
      raw: tool,
      run: (args) => {
        // t51: a model-written edge must point back at the source text. Tests that
        // do not care about the anchor get one; tests about the anchor pass their own.
        const withAnchor = args?.action !== undefined && (args.action === 'add' || args.action === 'retype')
          && (args.origin ?? 'model') === 'model'
          && args.anchorMaterialId === undefined
          ? { ...args, anchorMaterialId: 'mat-test', anchorPage: 7 }
          : args
        return tool.execute(withAnchor, { callId: 'edge-test', arguments: withAnchor, signal: new AbortController().signal })
      },
      render: (value) => tool.output.render({}, value).map((part) => part.text ?? '').join('\n'),
    })
  } finally {
    db.close()
  }
}

test('the schema gives edges a relation type, and old edges default to 从属', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-edge-schema-'))
  const dbPath = path.join(dir, 'old.db')
  try {
    // Build a v6-shaped database: graph_edges without the v7 columns.
    const { DatabaseSync } = await import('node:sqlite')
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE notes (
        id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
        source_path TEXT, source_page INTEGER, source_page_end INTEGER, source_material_id TEXT,
        source_para_start INTEGER, source_para_end INTEGER, form TEXT NOT NULL DEFAULT 'quiz',
        tags TEXT NOT NULL DEFAULT '[]', images TEXT NOT NULL DEFAULT '[]', selection_id TEXT,
        origin TEXT NOT NULL DEFAULT 'model', skill_name TEXT, skill_version TEXT,
        rev INTEGER NOT NULL DEFAULT 1, model_rev INTEGER, created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT '');
      CREATE TABLE graph_edges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_note TEXT NOT NULL, to_note TEXT NOT NULL, basis TEXT NOT NULL,
        origin TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE (from_note, to_note, basis));
      INSERT INTO notes (id) VALUES ('a'), ('b');
      INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at)
        VALUES ('a', 'b', '同册顺序', 'tag', '2026-11-01T00:00:00.000Z');
      PRAGMA user_version = 6;
    `)
    legacy.close()

    const db = openDatabase(dbPath)
    try {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
      const columns = db.prepare('PRAGMA table_info(graph_edges)').all().map((row) => row.name)
      for (const column of ['relation', 'evidence', 'batch_id']) assert.ok(columns.includes(column), column)
      const migrated = db.prepare('SELECT relation, evidence, batch_id, basis FROM graph_edges').get()
      // Old edges were written by the tag/sequence linkers = structural membership.
      assert.equal(migrated.relation, 'subordinate')
      assert.equal(migrated.evidence, null, '旧边没有依据，不能凭空编一个')
      assert.equal(migrated.batch_id, null, '旧边不属于任何批次')
      assert.equal(migrated.basis, '同册顺序')
      // v8 allows the fifth type (`related`) and still refuses anything else.
      db.prepare('UPDATE graph_edges SET relation = ?').run('related')
      assert.equal(db.prepare('SELECT relation FROM graph_edges').get().relation, 'related')
      assert.throws(
        () => db.prepare('UPDATE graph_edges SET relation = ?').run('because'),
        /CHECK/,
      )
    } finally {
      db.close()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the three active relations can be written; 从属/对比 stay readable but cannot be created', async () => {
  await withEdges(['a', 'b', 'c', 'd'], async ({ run, db }) => {
    const pairs = [
      ['a', 'b', 'related'],
      ['b', 'c', 'prerequisite'],
      ['c', 'd', 'derivation'],
    ]
    for (const [from, to, relation] of pairs) {
      const result = await run({ action: 'add', from, to, relation, evidence: `${from}→${to} 的依据：讲义 P.${from.charCodeAt(0) % 10}` })
      assert.equal(result.ok, true)
      assert.equal(result.verified, true)
      assert.equal(result.edge.relation, relation)
      assert.equal(result.edge.relationLabel, RELATION_TYPES[relation])
      assert.match(result.batchId, /^b-/)
    }
    const stored = db.prepare('SELECT relation, evidence FROM graph_edges ORDER BY id').all()
    assert.deepEqual(stored.map((row) => row.relation), ['related', 'prerequisite', 'derivation'])
    for (const row of stored) assert.ok(String(row.evidence).includes('依据'))

    // list filters by type.
    const onlyDerivation = await run({ action: 'list', relation: 'derivation' })
    assert.deepEqual(onlyDerivation.edges.map((edge) => edge.relation), ['derivation'])
    const touchingB = await run({ action: 'list', noteId: 'b' })
    assert.equal(touchingB.edges.length, 2)

    // 从属 / 对比 不再画成边：它们分别由 tag 父子、同父兄弟表达。
    for (const legacy of ['subordinate', 'contrast']) {
      await assert.rejects(
        run({ action: 'add', from: 'a', to: 'c', relation: legacy, evidence: '旧类型' }),
        (error) => {
          assert.equal(error.code, 'legacy-relation')
          assert.match(error.message, /tag 父子|同父兄弟/)
          return true
        },
      )
    }
    // …but rows that already have them still read back with their label.
    db.prepare("INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at, relation) VALUES ('a', 'd', '同册顺序', 'tag', '2026-11-01T00:00:00.000Z', 'subordinate')").run()
    const listed = await run({ action: 'list' })
    const legacyRow = listed.edges.find((edge) => edge.relation === 'subordinate')
    assert.ok(legacyRow, '旧数据要能读出来')
    assert.equal(legacyRow.relationLabel, '从属')
    assert.equal(legacyRow.structural, true, '连边器写的是结构边，不是知识关系')
  })
})

test('evidence is mandatory: an edge without a reason is refused', async () => {
  await withEdges(['a', 'b'], async ({ run, db }) => {
    for (const evidence of [undefined, '', '   ']) {
      await assert.rejects(
        run({ action: 'add', from: 'a', to: 'b', relation: 'prerequisite', evidence }),
        /evidence 不能为空/,
      )
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graph_edges').get().n, 0, '一条都不许落库')
    // retype is a judgement too, so it needs evidence as well.
    const added = await run({ action: 'add', from: 'a', to: 'b', relation: 'prerequisite', evidence: '定理 3' })
    await assert.rejects(
      run({ action: 'retype', from: 'a', to: 'b', relation: 'derivation', evidence: '' }),
      /evidence 不能为空/,
    )
    const stored = db.prepare('SELECT relation FROM graph_edges WHERE id = ?').get(added.edge.id)
    assert.equal(stored.relation, 'prerequisite', '被拒的 retype 不能半途改掉类型')
  })
})

test('an illegal relation is rejected with the allowed list', async () => {
  await withEdges(['a', 'b'], async ({ run }) => {
    await assert.rejects(
      run({ action: 'add', from: 'a', to: 'b', relation: 'because', evidence: '随便' }),
      (error) => {
        assert.match(error.message, /关系类型必须是/)
        assert.deepEqual(error.allowed, ['prerequisite', 'derivation', 'related'])
        return true
      },
    )
    await assert.rejects(run({ action: 'add', from: 'a', to: 'b', relation: '从属', evidence: '中文当键' }), /关系类型必须是/)
    await assert.rejects(run({ action: 'add', from: 'a', to: 'a', relation: 'prerequisite', evidence: '自环' }), /自环/)
  })
})

test('a cycle is refused and the message names the nodes on it', async () => {
  await withEdges(['a', 'b', 'c'], async ({ run, db }) => {
    await run({ action: 'add', from: 'a', to: 'b', relation: 'prerequisite', evidence: 'A 先于 B' })
    await run({ action: 'add', from: 'b', to: 'c', relation: 'prerequisite', evidence: 'B 先于 C' })
    await assert.rejects(
      run({ action: 'add', from: 'c', to: 'a', relation: 'derivation', evidence: 'C 推出 A' }),
      (error) => {
        assert.equal(error.code, 'cycle')
        assert.match(error.message, /形成环/)
        // The whole loop is named, starting at the new edge.
        assert.deepEqual(error.nodes, ['c', 'a', 'b', 'c'])
        assert.match(error.message, /c → a → b → c/)
        return true
      },
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graph_edges').get().n, 2, '被拒的边不能落库')
    // The reverse of a two-node edge is a cycle too.
    await withEdges(['x', 'y'], async ({ run: run2 }) => {
      await run2({ action: 'add', from: 'x', to: 'y', relation: 'related', evidence: '对照' })
      await assert.rejects(
        run2({ action: 'add', from: 'y', to: 'x', relation: 'related', evidence: '反向对照' }),
        /形成环/,
      )
    })
  })
})

test('one batch can be undone as a unit — five adds, one undo', async () => {
  await withEdges(['a', 'b', 'c', 'd', 'e'], async ({ run, db }) => {
    // Five edges written in one batch, via the data layer (the tool makes one
    // batch per call; a batch is a set of ops, not a single op).
    const batchId = 'b-manual-batch-1'
    const pairs = [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'e'], ['a', 'e']]
    for (const [from, to] of pairs) {
      addEdge(db, { from, to, relation: 'prerequisite', evidence: `${from}→${to} 讲稿`, anchor: { materialId: 'mat-test', page: 3 }, batchId, now: NOW })
    }
    assert.equal(listEdges(db).length, 5)
    const undone = await run({ action: 'undo', batchId })
    assert.equal(undone.ok, true)
    assert.equal(undone.changed, 5)
    assert.equal(undone.verified, true)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graph_edges').get().n, 0, '整批撤掉')
    // The log survives (append-only), and a second undo is refused.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM edge_ops WHERE batch_id = ?').get(batchId).n, 5)
    await assert.rejects(run({ action: 'undo', batchId }), /已经撤过了/)
  })
})

test('undo restores what remove and retype changed', async () => {
  await withEdges(['a', 'b'], async ({ run, db }) => {
    const added = await run({ action: 'add', from: 'a', to: 'b', relation: 'prerequisite', evidence: '定理 3' })
    const retyped = await run({ action: 'retype', from: 'a', to: 'b', relation: 'derivation', evidence: '两者对照' })
    assert.equal(retyped.edge.relation, 'derivation')
    const undoRetype = await run({ action: 'undo', batchId: retyped.batchId })
    assert.equal(undoRetype.ok, true)
    assert.equal(
      db.prepare('SELECT relation FROM graph_edges WHERE id = ?').get(added.edge.id).relation,
      'prerequisite',
      '撤销 retype 要还原成原来的类型',
    )

    const removed = await run({ action: 'remove', from: 'a', to: 'b' })
    assert.equal(removed.ok, true)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graph_edges').get().n, 0)
    const undoRemove = await run({ action: 'undo', batchId: removed.batchId })
    assert.equal(undoRemove.ok, true)
    const restored = db.prepare('SELECT relation, evidence, origin FROM graph_edges').get()
    assert.equal(restored.relation, 'prerequisite')
    assert.equal(restored.evidence, '定理 3')
    assert.equal(restored.origin, 'model')
  })
})

test('write-then-read-back: a tampered row is reported, never silently accepted', async () => {
  await withEdges(['a', 'b'], async ({ run, db }) => {
    const result = await run({ action: 'add', from: 'a', to: 'b', relation: 'derivation', evidence: '推导链' })
    assert.equal(result.verified, true)
    // Simulate a write that did not land as promised (e.g. a trigger rewriting it).
    db.exec(`CREATE TRIGGER edge_tamper AFTER INSERT ON graph_edges
             BEGIN UPDATE graph_edges SET relation = 'contrast' WHERE id = NEW.id; END`)
    await assert.rejects(
      run({ action: 'add', from: 'b', to: 'a', relation: 'prerequisite', evidence: '被篡改' }),
      (error) => {
        assert.match(error.message, /写后读回不一致|形成环/)
        return true
      },
    )
    db.exec('DROP TRIGGER edge_tamper')
  })
})

test('a batch written by the tool can be undone with the id it returned', async () => {
  await withEdges(['a', 'b'], async ({ run }) => {
    const added = await run({ action: 'add', from: 'a', to: 'b', relation: 'prerequisite', evidence: '同一节' })
    const undone = await run({ action: 'undo', batchId: added.batchId })
    assert.equal(undone.ok, true)
    assert.equal(undone.changed, 1)
    const listed = await run({ action: 'list' })
    assert.deepEqual(listed.edges, [])
  })
})

test('undoBatch refuses an unknown batch instead of reporting a no-op success', async () => {
  await withEdges(['a'], async ({ db }) => {
    assert.throws(() => undoBatch(db, { batchId: 'b-nope', now: NOW }), /没有批次/)
    assert.throws(() => undoBatch(db, { batchId: '   ', now: NOW }), /batchId 不能为空/)
  })
})
