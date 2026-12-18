/**
 * t55：依据用 `[[…]]` 链接写 —— 文本自由、解析不到不报错（标「尚未创建」）。
 *
 * 用户 2026-11-08 的最终口径：
 * 1. 链接文本自由，`[[正则系综与微正则的区别]]` 就是主用法；`[[P.42]]`、
 *    `[[note:标题]]`、`[[tag:路径]]` 仍认，前缀只为消歧；
 * 2. 解析得到 → 可点链接；解析不到 → `status: 'pending'`（「尚未创建」），
 *    **不是错误**，界面画虚链接；
 * 3. 模型加的边仍要 **≥1 个能落地的目标**（已有 note 或存在的页），否则
 *    `missing-anchor`；
 * 4. 用户边（origin=user）一句话即可，不用链接；
 * 5. `evidence` 原文一字不改；解析出的页/段照填 v8 已有列（不升 schema）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import {
  EVIDENCE_LINK_FORMS,
  addEdge,
  evidenceLinks,
  parseEvidenceLink,
  resolveEvidenceLinks,
} from '../src/graph-edges.js'
import { graphPayload } from '../src/graph-route.js'

const NOW = '2026-11-08T09:00:00.000Z'
const LATER = '2026-11-08T10:00:00.000Z'

/**
 * A database with one parsed material (100 pages) and a few notes.
 *
 * @param {(ctx: { db: any }) => void} body
 */
function withNotes(body) {
  const db = openDatabase(':memory:')
  try {
    db.prepare(`INSERT INTO materials (id, path, sha256, size, format, title, status, page_count, created_at, updated_at)
      VALUES ('m1', '/tmp/m1.pdf', 'sha', 1, 'pdf', '统计力学讲义', 'parsed', 100, ?, ?)`).run(NOW, NOW)
    insertNote(db, { id: 'a', title: '配分函数的定义', tags: ['统计力学/系综'], sourceMaterialId: 'm1', sourcePage: 10, now: NOW })
    insertNote(db, { id: 'b', title: '正则系综与微正则的区别', tags: [], sourceMaterialId: 'm1', sourcePage: 12, now: NOW })
    insertNote(db, { id: 'c', title: '第三张', tags: [], sourceMaterialId: 'm1', sourcePage: 20, now: NOW })
    return body({ db })
  } finally {
    db.close()
  }
}

test('the four link forms parse: free text, page, page#paragraph, note, tag', () => {
  assert.deepEqual(parseEvidenceLink('正则系综与微正则的区别'), { kind: 'text', text: '正则系综与微正则的区别' })
  assert.deepEqual(parseEvidenceLink('P.42'), { kind: 'page', page: 42, paraStart: null, paraEnd: null })
  assert.deepEqual(parseEvidenceLink('P.42#2'), { kind: 'page', page: 42, paraStart: 2, paraEnd: 2 })
  assert.deepEqual(parseEvidenceLink('note:配分函数的定义'), { kind: 'note', title: '配分函数的定义' })
  assert.deepEqual(parseEvidenceLink('tag:统计力学/系综'), { kind: 'tag', tagPath: '统计力学/系综' })
  // 多链接按出现顺序切开，原文由调用方保留。
  assert.deepEqual(
    evidenceLinks('见 [[P.42]]、[[正则系综与微正则的区别]]').map((link) => link.body),
    ['P.42', '正则系综与微正则的区别'],
  )
})

test('resolvable links become clickable targets; a missing one is 「尚未创建」, not an error', () => {
  withNotes(({ db }) => {
    const resolved = resolveEvidenceLinks(
      db,
      '[[正则系综与微正则的区别]] 里说的，见 [[P.42#2]]、[[tag:统计力学/系综]]，还有个 [[还没建的想法]]',
      { materialId: 'm1', paragraphCountFor: () => 5 },
    )
    const byText = new Map(resolved.links.map((link) => [link.text, link]))
    // 自由文本 → 已有 note（noteId 有落点）。
    assert.equal(byText.get('正则系综与微正则的区别').resolved, true)
    assert.equal(byText.get('正则系综与微正则的区别').kind, 'text')
    assert.equal(byText.get('正则系综与微正则的区别').target.noteId, 'b')
    // 页 + 段：填进锚点（材料/页/段）。
    assert.deepEqual(byText.get('[[P.42#2]]').target, { materialId: 'm1', page: 42, paraStart: 2, paraEnd: 2 })
    // tag
    assert.deepEqual(byText.get('统计力学/系综').target, { tagPath: '统计力学/系综' })
    // 解析不到的：pending，带 reason，不抛错。
    const pending = byText.get('还没建的想法')
    assert.equal(pending.resolved, false)
    assert.equal(pending.status, 'pending')
    assert.equal(pending.reason, 'text-missing')
    assert.equal(pending.target, null)
    // 锚点取第一个可解析的页链接。
    assert.deepEqual(resolved.anchor, { materialId: 'm1', page: 42, paraStart: 2, paraEnd: 2 })
    // 落点 = 一条自由文本命中的 note + 一个存在的页；tag 不算落点（合同：note 或页）。
    assert.equal(resolved.landingTargets, 2)
  })
})

test('the three unresolved reasons stay distinct (page missing / paragraph / note or tag)', () => {
  withNotes(({ db }) => {
    const resolved = resolveEvidenceLinks(
      db,
      '[[P.999]] 与 [[P.42#9]] 与 [[note:不存在的笔记]] 与 [[tag:没/用过]]',
      { materialId: 'm1', paragraphCountFor: (materialId, page) => (page === 42 ? 5 : null) },
    )
    const reasons = Object.fromEntries(resolved.links.map((link) => [link.text, link.reason]))
    assert.equal(reasons['[[P.999]]'], 'page-missing', '页不存在')
    assert.equal(reasons['[[P.42#9]]'], 'paragraph-missing', '页存在但没有该段')
    assert.equal(reasons['不存在的笔记'], 'note-missing', 'note 不存在')
    assert.equal(reasons['没/用过'], 'tag-missing', 'tag 不存在')
    // 全都是 pending，没有一条被当成错误抛出。
    assert.ok(resolved.links.every((link) => link.resolved === false && link.status === 'pending'))
    assert.equal(resolved.landingTargets, 0)
  })
})

test('a model edge may rely on a link alone, and its page/paragraph land in the v8 columns', () => {
  withNotes(({ db }) => {
    const edge = addEdge(db, {
      from: 'a', to: 'b', relation: 'prerequisite',
      evidence: '先看 [[P.42#2]]，再读 [[正则系综与微正则的区别]]',
      origin: 'model', batchId: 'b-1', now: LATER,
    })
    assert.equal(edge.edge.evidenceKind, 'anchor')
    assert.deepEqual(edge.edge.anchor, { materialId: 'm1', page: 42, paraStart: 2, paraEnd: 2 })
    // 原文不改写。
    assert.equal(edge.edge.evidence, '先看 [[P.42#2]]，再读 [[正则系综与微正则的区别]]')
    // 没有新增列：schema 仍无 links / evidence_url 之类。
    const columns = db.prepare('PRAGMA table_info(graph_edges)').all().map((row) => row.name)
    assert.deepEqual(columns.filter((name) => /link|url/i.test(name)), [])
  })
})

test('a model edge with no landing target is still refused, and the message shows the forms', () => {
  withNotes(({ db }) => {
    assert.throws(
      () => addEdge(db, {
        from: 'a', to: 'b', relation: 'derivation',
        evidence: '只有 [[还没建的想法]] 和 [[P.999]]',
        origin: 'model', batchId: 'b-2', now: LATER,
      }),
      (error) => {
        assert.equal(error.code, 'missing-anchor')
        assert.match(error.message, /模型加边必须给原文位置/)
        // 四种写法都在提示里。
        for (const form of EVIDENCE_LINK_FORMS) assert.ok(error.message.includes(form), form)
        assert.match(error.message, /还没落地/)
        return true
      },
    )
    // 没有链接也没有锚点：同一个拒绝。
    assert.throws(
      () => addEdge(db, {
        from: 'a', to: 'b', relation: 'related', evidence: '凭感觉',
        origin: 'model', batchId: 'b-3', now: LATER,
      }),
      /模型加边必须给原文位置/,
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graph_edges').get().n, 0)
  })
})

test('a user edge still only needs one sentence — no link required', () => {
  withNotes(({ db }) => {
    const edge = addEdge(db, {
      from: 'a', to: 'c', relation: 'related',
      evidence: '我在学微正则时想起正则的区别',
      origin: 'user', batchId: 'b-4', now: LATER,
    })
    assert.equal(edge.edge.evidenceKind, 'user-statement')
    assert.equal(edge.edge.anchor, null)
  })
})

test('the payload returns links[] with resolved / pending, and keeps evidence verbatim', () => {
  withNotes(({ db }) => {
    db.prepare(`INSERT INTO graph_edges
      (from_note, to_note, basis, origin, created_at, relation, evidence, evidence_kind, evidence_material_id, evidence_page)
      VALUES ('a', 'b', 'manual', 'model', ?, 'prerequisite', ?, 'anchor', 'm1', 42)`)
      .run(LATER, '先看 [[P.42]]，还有 [[还没建的想法]] 与 [[tag:统计力学/系综]]')
    const payload = graphPayload(db)
    const edge = payload.edges.find((entry) => entry.relation === 'prerequisite')
    assert.equal(edge.evidence, '先看 [[P.42]]，还有 [[还没建的想法]] 与 [[tag:统计力学/系综]]', 'evidence 原文不改写')
    const byKind = Object.fromEntries(edge.links.map((link) => [link.kind, link]))
    assert.equal(byKind.page.resolved, true)
    assert.equal(byKind.page.target.page, 42)
    assert.equal(byKind.tag.resolved, true)
    assert.equal(byKind.text.resolved, false)
    assert.equal(byKind.text.status, 'pending')
    // 每条 link 都带原文写法（界面照它把文本换成链接）。
    for (const link of edge.links) assert.equal(typeof link.raw, 'string')
  })
})
