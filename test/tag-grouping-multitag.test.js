/**
 * t52（回退后）：tag 判法（带 `/` 才算分组）+ 多 tag 落未分组 + 多空间可切 + 无层数上限。
 *
 * 用户 2026-11-08 的立场：**一张 note 在图上只出现一次**；同一 tag 空间内一张
 * note 若有两个分组 tag，**不替他选、也不重复画**——落「未分组」，并在
 * `multiTagNotes` 里列出命中的 tag 与一句提示。多套 tag 空间靠**切维度**
 * （`?space=`）解决。
 *
 * 规则清单：
 * 1. tag 含 `/` → 分组（上图）；不含 `/` → 只作检索；
 * 2. 一张 note 只占一个位置：`noteCount === uniqueNotes`；
 * 3. 两个分组 tag → `multiTagNotes` 一条 + 未分组，不引入任何优先规则；
 * 4. 多套空间可切；
 * 5. 层数不设上限（t47 的 `MAX_REGION_DEPTH` / `too-deep` 已删）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { graphPayload } from '../src/graph-route.js'
import { groupingView } from '../src/graph-views.js'

const NOW = '2026-11-08T09:00:00.000Z'

/**
 * @param {{ id: string, tags: string[], materialId?: string, page?: number }[]} spec
 * @param {(ctx: { db: any }) => void} body
 */
function withNotes(spec, body) {
  const db = openDatabase(':memory:')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS graph_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, from_note TEXT NOT NULL, to_note TEXT NOT NULL,
      basis TEXT NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL)`)
    for (const note of spec) {
      insertNote(db, {
        id: note.id,
        title: `笔记 ${note.id}`,
        tags: note.tags,
        sourceMaterialId: note.materialId,
        sourcePage: note.page,
        now: NOW,
      })
    }
    return body({ db })
  } finally {
    db.close()
  }
}

test('one note, one position: 图上位置数恒等于唯一 note 数', async () => {
  await withNotes([
    { id: 'n1', tags: ['统计力学/系综'] },
    { id: 'n2', tags: ['统计力学/系综/正则'] },
    { id: 'n3', tags: ['复习/第3轮'] },
    { id: 'n4', tags: [] },
  ], ({ db }) => {
    const grouping = graphPayload(db, undefined, { groupBy: 'tag' }).grouping
    assert.equal(grouping.counts.noteCount, 4)
    assert.equal(grouping.counts.uniqueNotes, 4)
    assert.equal(grouping.counts.noteCount, grouping.counts.uniqueNotes, '图上位置数 = 唯一 note 数')
    // 每个 note id 在整棵区域树里只出现一次。
    for (const id of ['n1', 'n2', 'n3', 'n4']) {
      const places = grouping.regions.filter((region) => region.notes.includes(id))
      assert.equal(places.length, 1, `${id} 只能在一个区域里`)
    }
    // 被回退的那些形状不该再出现。
    assert.equal('placements' in grouping, false, 'placements 已删')
    assert.equal('dedupe' in grouping, false, 'dedupe 开关已删')
    assert.equal('nodeCount' in grouping.counts, false, 'nodeCount 三件套已回到朴素口径')
    assert.equal('duplicates' in grouping.counts, false, 'duplicates 已删')
  })
})

test('two grouping tags on one note: not chosen for the user, reported instead', async () => {
  await withNotes([
    { id: 'multi', tags: ['统计力学/系综', '统计力学/系综/微正则'] },
    { id: 'single', tags: ['统计力学/系综/正则'] },
  ], ({ db }) => {
    const grouping = graphPayload(db, undefined, { groupBy: 'tag' }).grouping
    // 它没有进任何 tag 区域，而是落未分组——不替用户选。
    const tagRegions = grouping.regions.filter((region) => !region.ungrouped)
    assert.ok(tagRegions.every((region) => !region.notes.includes('multi')), '不许替用户挑一个区域')
    assert.equal(grouping.regions.find((region) => region.ungrouped).notes.includes('multi'), true)
    // 两个 tag 都列出来 + 一句提示。
    assert.equal(grouping.multiTagNotes.length, 1)
    const entry = grouping.multiTagNotes[0]
    assert.equal(entry.id, 'multi')
    assert.deepEqual(entry.tags, ['统计力学/系综', '统计力学/系综/微正则'])
    assert.match(entry.message, /选一个/)
    assert.equal(grouping.counts.multiTagNotes, 1)
    // 另一张正常上图。
    assert.equal(grouping.regions.some((region) => region.notes.includes('single')), true)
    // 计数仍然对得上。
    assert.equal(grouping.counts.noteCount, grouping.counts.uniqueNotes)
    assert.equal(grouping.counts.ungroupedNotes, 1)
  })
})

test('a tag without `/` is search-only: no region, and the note is 未分组', async () => {
  await withNotes([
    { id: 'bare', tags: ['微正则'] },
    { id: 'dotted', tags: ['统计力学/系综'] },
    { id: 'none', tags: [] },
  ], ({ db }) => {
    const grouping = graphPayload(db, undefined, { groupBy: 'tag' }).grouping
    assert.ok(
      grouping.regions.filter((region) => !region.ungrouped).every((region) => !region.notes.includes('bare')),
      '裸 tag 不该有自己的区域',
    )
    assert.equal(grouping.regions.find((region) => region.ungrouped).notes.includes('bare'), true)
    assert.deepEqual(grouping.searchOnlyTags, ['微正则'])
    assert.equal(grouping.ungrouped.count, 2)
    assert.match(grouping.ungrouped.hint, /带 `\/` 的 tag/)
    // 裸 tag 不算"两个分组 tag"，不该进 multiTagNotes。
    assert.deepEqual(grouping.multiTagNotes, [])
  })
})

test('multiple tag spaces are switchable dimensions (?space=), and switching settles the ambiguity', async () => {
  await withNotes([
    { id: 'a', tags: ['统计力学/系综'] },
    { id: 'b', tags: ['统计力学/系综/微正则'] },
    { id: 'c', tags: ['复习/第3轮'] },
    // 一张 note 两套空间各一个 tag：全量视图里落未分组；切到任一空间就能上图。
    { id: 'd', tags: ['统计力学/系综/正则', '复习/第1轮'] },
  ], ({ db }) => {
    const all = graphPayload(db, undefined, { groupBy: 'tag' }).grouping
    assert.deepEqual(all.spaces.map((space) => space.label), ['复习', '统计力学'])
    assert.equal(all.multiTagNotes.some((entry) => entry.id === 'd'), true, '跨空间两个 tag 也算待选')

    const onlyStat = graphPayload(db, undefined, { groupBy: 'tag', space: '统计力学' }).grouping
    assert.equal(onlyStat.space, '统计力学')
    const statRegions = onlyStat.regions.filter((region) => !region.ungrouped).map((region) => region.label).sort()
    assert.deepEqual(statRegions, ['微正则', '正则', '统计力学', '系综'].sort())
    assert.equal(onlyStat.regions.some((region) => region.notes.includes('d')), true, '切到这套空间后 d 有唯一归属')

    const onlyReview = graphPayload(db, undefined, { groupBy: 'tag', space: '复习' }).grouping
    assert.equal(onlyReview.regions.some((region) => region.notes.includes('d')), true)
    assert.equal(onlyReview.multiTagNotes.length, 0, '切空间后不再有歧义')
  })
})

test('no depth limit: a five-level tag builds a five-level tree in the payload', async () => {
  await withNotes([{ id: 'deep', tags: ['a/b/c/d/e'] }], ({ db }) => {
    const grouping = graphPayload(db, undefined, { groupBy: 'tag' }).grouping
    assert.deepEqual(
      grouping.regions.map((region) => region.level).sort((a, b) => a - b),
      [1, 2, 3, 4, 5],
      '五层都要在',
    )
    assert.equal(grouping.regions.at(-1).label, 'e')
    assert.equal(grouping.counts.ungroupedNotes, 0)
  })
})

test('material / chapter / order are unaffected: one note, one region, no multi-tag noise', async () => {
  const db = openDatabase(':memory:')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS graph_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, from_note TEXT NOT NULL, to_note TEXT NOT NULL,
      basis TEXT NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL)`)
    db.prepare(`INSERT INTO materials (id, path, sha256, size, format, title, subject, volume, semester, grade, stage,
      status, page_count, parsed_at, created_at, updated_at, order_label)
      VALUES ('m1', '/tmp/m1.pdf', 's', 1, 'pdf', '讲义', NULL, NULL, NULL, NULL, NULL, 'registered', 10, NULL, ?, ?, 'week3')`).run(NOW, NOW)
    // 一张 note 两个分组 tag：tag 维度会歧义，其它维度按资料/章/顺序分组照旧。
    insertNote(db, { id: 'x', title: 'X', tags: ['统计力学/系综', '统计力学/系综/微正则'], sourceMaterialId: 'm1', sourcePage: 3, now: NOW })
    insertNote(db, { id: 'y', title: 'Y', tags: ['微正则'], sourceMaterialId: 'm1', sourcePage: 4, now: NOW })
    const outlines = new Map([['m1', {
      materialId: 'm1', title: '讲义', pageCount: 10,
      chapters: [{ id: 'm1:ch:1', number: 1, title: '第一章', page: 1, pageEnd: 10, sections: [] }],
    }]])
    for (const groupBy of ['material', 'chapter', 'order']) {
      const grouping = graphPayload(db, undefined, { groupBy, outlines }).grouping
      assert.equal(grouping.counts.noteCount, 2, groupBy)
      assert.equal(grouping.counts.uniqueNotes, 2, groupBy)
      assert.equal(grouping.counts.multiTagNotes, 0, `${groupBy} 不该有 tag 歧义`)
      assert.equal(grouping.counts.ungroupedNotes, 0, `${groupBy} 不该有未分组`)
    }
    // space 只对 tag 生效，别的维度忽略它。
    const viaView = groupingView({
      notes: [{ id: 'x', tags: [], source: { materialId: 'm1', page: 3 } }],
      edges: [],
      materials: [{ id: 'm1', title: '讲义' }],
      groupBy: 'material',
      space: '统计力学',
    })
    assert.equal(viaView.counts.uniqueNotes, 1)
    assert.deepEqual(viaView.spaces, [])
  } finally {
    db.close()
  }
})
