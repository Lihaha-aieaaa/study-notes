/**
 * t51: three kinds of edge, two kinds of evidence.
 *
 * The user's decision (2026-11-08): 「不需要那么强调边」——
 * - 只有三类主动创建：前置 `prerequisite` / 推导 `derivation` / 关联 `related`；
 *   从属与对比交给 tag 层级（父子 / 同父兄弟），历史行保留但不再新建；
 * - 证据分两种来源：**模型**写的边必须带锚点（资料 → 页 → 段，能点回原文），
 *   **用户**口述的边只写一句话就行（知识连接常来自回忆，不来自文本）；
 * - 连边器（顺序 / 同标签）也不许再新建边：顺序是排版事实，由位置锚点表达。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { MISSING_ANCHOR_MESSAGE, addEdge, listEdges, retypeEdge } from '../src/graph-edges.js'
import { linkByTag, linkSequence } from '../src/graph.js'
import { graphPayload } from '../src/graph-route.js'

const NOW = '2026-11-08T10:00:00.000Z'

/**
 * @param {string[]} ids
 * @param {(ctx: { db: any }) => Promise<void>} body
 */
async function withNotes(ids, body) {
  const db = openDatabase(':memory:')
  try {
    for (const id of ids) insertNote(db, { id, title: `笔记 ${id}`, now: NOW })
    await body({ db })
  } finally {
    db.close()
  }
}

test('a model edge without an anchor is refused, and the message says why the user path differs', async () => {
  await withNotes(['a', 'b'], async ({ db }) => {
    assert.throws(
      () => addEdge(db, {
        from: 'a', to: 'b', relation: 'prerequisite', evidence: '定理 3 先讲', origin: 'model',
        batchId: 'b-1', now: NOW,
      }),
      (error) => {
        assert.equal(error.code, 'missing-anchor')
        // The model must not conclude "edges always need an anchor".
        assert.match(error.message, /模型加边必须给原文位置/)
        assert.match(error.message, /origin=user/)
        assert.match(error.message, /只写一句话/)
        // t55 起消息后面会追加「也可以写 [[…]] 链接」与四种写法，所以用前缀判定。
        assert.ok(error.message.startsWith(MISSING_ANCHOR_MESSAGE))
        assert.match(error.message, /\[\[P\.42\]\]/)
        return true
      },
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graph_edges').get().n, 0, '被拒的边不许落库')

    // A half anchor (material but no page) is not an anchor.
    assert.throws(
      () => addEdge(db, {
        from: 'a', to: 'b', relation: 'derivation', evidence: '推了一下', origin: 'model',
        anchor: { materialId: 'mat-1' }, batchId: 'b-2', now: NOW,
      }),
      /模型加边必须给原文位置/,
    )
  })
})

test('model edges carry the anchor; user edges may be one sentence without one', async () => {
  await withNotes(['a', 'b', 'c'], async ({ db }) => {
    const model = addEdge(db, {
      from: 'a', to: 'b', relation: 'prerequisite', evidence: '第 12 页先讲惯性系',
      origin: 'model', anchor: { materialId: 'mat-1', page: 12, paraStart: 3, paraEnd: 4 },
      batchId: 'b-model', now: NOW,
    })
    assert.equal(model.edge.evidenceKind, 'anchor')
    assert.deepEqual(model.edge.anchor, { materialId: 'mat-1', page: 12, paraStart: 3, paraEnd: 4 })

    // 用户口述：一条回忆，没有原文位置。
    const user = addEdge(db, {
      from: 'b', to: 'c', relation: 'related',
      evidence: '我在学微正则时想起正则的区别', origin: 'user', batchId: 'b-user', now: NOW,
    })
    assert.equal(user.edge.evidenceKind, 'user-statement')
    assert.equal(user.edge.anchor, null)
    assert.equal(user.edge.evidence, '我在学微正则时想起正则的区别')

    // 空证据仍然是噪声：两种来源都拒绝。
    for (const origin of ['model', 'user']) {
      assert.throws(
        () => addEdge(db, {
          from: 'a', to: 'c', relation: 'related', evidence: '   ', origin,
          anchor: { materialId: 'mat-1', page: 1 }, batchId: 'b-empty', now: NOW,
        }),
        /evidence 不能为空/,
      )
    }

    // retype 也要守同样的规矩：模型改类型同样要锚点。
    assert.throws(
      () => retypeEdge(db, { from: 'b', to: 'c', relation: 'derivation', evidence: '改成推导', origin: 'model', batchId: 'b-rt', now: NOW }),
      /模型加边必须给原文位置/,
    )
  })
})

test('the connectors no longer create edges at all (顺序由位置锚点表达)', async () => {
  await withNotes(['a', 'b', 'c', 'd'], async ({ db }) => {
    const sequence = linkSequence(db, ['a', 'b', 'c', 'd'], { now: NOW })
    assert.equal(sequence.created, 0, '顺序连边器已停用')
    assert.equal(sequence.retired, true)

    const tags = linkByTag(db, [
      { id: 'a', tags: ['统计力学'] },
      { id: 'b', tags: ['统计力学'] },
      { id: 'c', tags: ['统计力学'] },
      { id: 'd', tags: ['数学'] },
    ], { now: NOW })
    assert.equal(tags.created, 0, '同标签连边器已停用')
    assert.equal(tags.retired, true)
    // 仍然如实回报每个 tag 有几张（读数用），但明确没连。
    assert.deepEqual(tags.groups.map((group) => [group.tag, group.notes, group.linked]), [['统计力学', 3, false], ['数学', 1, false]])

    const rows = db.prepare('SELECT relation, origin FROM graph_edges').all()
    assert.deepEqual(rows, [], '一条边都不该落下')
    assert.equal(
      rows.filter((row) => row.relation === 'subordinate' || row.relation === 'contrast').length,
      0,
      '连边器不许产出从属 / 对比',
    )
  })
})

test('the payload exposes evidence text + anchor, marks structural edges, and hides 关联 by default', async () => {
  await withNotes(['a', 'b', 'c'], async ({ db }) => {
    // One knowledge edge with an anchor, one user statement of `related`,
    // and one legacy connector row (historical data, untouched).
    addEdge(db, {
      from: 'a', to: 'b', relation: 'prerequisite', evidence: '第 12 页的定理',
      origin: 'model', anchor: { materialId: 'mat-1', page: 12, paraStart: 2 }, batchId: 'b-1', now: NOW,
    })
    addEdge(db, {
      from: 'b', to: 'c', relation: 'related', evidence: '做练习时想起这张',
      origin: 'user', batchId: 'b-2', now: NOW,
    })
    db.prepare(`INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at, relation)
                VALUES ('a', 'b', 'sequence', 'model', ?, 'subordinate')`).run(NOW)

    const payload = graphPayload(db)
    const knowledge = payload.edges.find((edge) => edge.relation === 'prerequisite')
    assert.ok(knowledge, '前置要画出来')
    assert.equal(knowledge.kind, 'knowledge')
    assert.equal(knowledge.evidence, '第 12 页的定理')
    assert.equal(knowledge.evidenceKind, 'anchor')
    assert.equal(knowledge.anchor.materialId, 'mat-1')
    assert.equal(knowledge.anchor.page, 12)
    assert.equal(knowledge.anchor.paraStart, 2)
    assert.equal(knowledge.anchor.href, '/study-notes/reader?materialId=mat-1&page=12', '锚点要能跳到原文页')
    assert.equal(knowledge.drawable, true)

    // 关联默认不画，但仍在返回里（可区分、可后开）。
    assert.equal(payload.edges.filter((edge) => edge.relation === 'related').length, 0, '关联默认不进图谱')
    assert.equal(payload.hiddenEdges.length, 1)
    assert.equal(payload.hiddenEdges[0].relation, 'related')
    assert.equal(payload.hiddenEdges[0].evidenceKind, 'user-statement')
    assert.equal(payload.hiddenEdges[0].anchor, null)
    assert.equal(payload.hiddenEdges[0].drawable, false)
    assert.equal(payload.stats.hiddenRelated, 1)

    // 历史连边器写的行：是结构边，不是知识关系，页面不该显示成「从属」。
    const structural = payload.edges.find((edge) => edge.kind === 'structural')
    assert.ok(structural, '历史结构边仍然存在')
    assert.equal(structural.relation, null, '结构边没有知识关系')
    assert.equal(structural.relationLabel, '结构（顺序 / 同组）')
    assert.equal(structural.evidenceKind, 'structural')

    // listEdges 也带上同样的字段（工具/调试用）。
    const listed = listEdges(db)
    const listedModel = listed.find((edge) => edge.evidenceKind === 'anchor')
    assert.equal(listedModel.anchor.page, 12)
  })
})

test('legacy relations stay readable but cannot be created (tag hierarchy owns them)', async () => {
  await withNotes(['a', 'b'], async ({ db }) => {
    for (const legacy of ['subordinate', 'contrast']) {
      assert.throws(
        () => addEdge(db, {
          from: 'a', to: 'b', relation: legacy, evidence: '旧类型', origin: 'user',
          batchId: 'b-legacy', now: NOW,
        }),
        (error) => {
          assert.equal(error.code, 'legacy-relation')
          assert.match(error.message, /tag 父子|同父兄弟/)
          assert.deepEqual(error.allowed, ['prerequisite', 'derivation', 'related'])
          return true
        },
      )
    }
    // Historical rows still read back with their own label.
    db.prepare(`INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at, relation)
                VALUES ('a', 'b', 'manual', 'user', ?, 'contrast')`).run(NOW)
    const contrast = listEdges(db).find((edge) => edge.relation === 'contrast')
    assert.equal(contrast.relationLabel, '对比')
  })
})

test('the missing-anchor message is a single exported constant', () => {
  assert.match(MISSING_ANCHOR_MESSAGE, /原文位置/)
})
