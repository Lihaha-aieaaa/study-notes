/**
 * t50: 分区 = 换分组键（tag / material / chapter / order），同一形状。
 *
 * The user's decision (2026-11-08): partitions are not four views. Every dimension
 * returns `region{id,label,count,children}` plus `region↔region` relation counts,
 * so the panel renders one thing and only the key changes. Every dimension also
 * has an 「未分组」 region — nothing is dropped because it has no tag, no outline,
 * or no ordering slot — and the counts (regions / notes / omitted) are honest.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { createGraphHandler, graphPayload } from '../src/graph-route.js'
import { groupingView } from '../src/graph-views.js'
import { GRAPH_GROUP_BY, parseGroupBy } from '../src/notes.js'

const NOW = '2026-11-08T09:00:00.000Z'

/** Register a material row without touching the disk. */
function addMaterial(db, id, fields = {}) {
  db.prepare(
    `INSERT INTO materials (id, path, sha256, size, format, title, subject, volume, semester, grade, stage,
       status, page_count, parsed_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    `/tmp/${id}.pdf`,
    'sha',
    1,
    'pdf',
    fields.title ?? id,
    fields.subject ?? null,
    null, null, null, null,
    fields.status ?? 'registered',
    fields.pageCount ?? 100,
    null,
    NOW,
    NOW,
  )
  if (fields.orderLabel !== undefined || fields.orderKey !== undefined) {
    db.prepare('UPDATE materials SET order_label = ?, order_key = ?, order_kind = ?, order_source = ? WHERE id = ?')
      .run(fields.orderLabel ?? null, fields.orderKey ?? null, fields.orderLabel ? 'date' : 'index', 'path', id)
  }
}

/** A book outline: two chapters, sections, page ranges. */
function outlineFor(materialId, title) {
  return {
    materialId,
    title,
    pageCount: 100,
    chapters: [
      { id: `${materialId}:ch:1`, number: 1, title: '第一章 绪论', page: 1, pageEnd: 40, sections: [] },
      { id: `${materialId}:ch:2`, number: 2, title: '第二章 方法与工具', page: 41, pageEnd: 90, sections: [] },
    ],
  }
}

/**
 * Database with materials and notes; `body` gets the db.
 *
 * @param {(db: any) => void} body
 */
async function withDb(body) {
  const db = openDatabase(':memory:')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS graph_edges (
      id INTEGER PRIMARY KEY AUTOINCREMENT, from_note TEXT NOT NULL, to_note TEXT NOT NULL,
      basis TEXT NOT NULL, origin TEXT NOT NULL, created_at TEXT NOT NULL)`)
    return await body(db)
  } finally {
    db.close()
  }
}

/** Insert a note and (optionally) edges. */
function note(db, id, fields = {}) {
  insertNote(db, {
    id,
    title: fields.title ?? id,
    tags: fields.tags ?? [],
    sourceMaterialId: fields.materialId,
    sourcePage: fields.page,
    now: NOW,
  })
}

function link(db, from, to) {
  db.prepare('INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(from, to, '同册顺序', 'model', NOW)
}

/** The shape every dimension must return. */
function assertSameShape(payload) {
  assert.equal(typeof payload.groupBy, 'string')
  assert.deepEqual(payload.dimensions, [...GRAPH_GROUP_BY])
  const grouping = payload.grouping
  assert.deepEqual(Object.keys(grouping).sort(), [
    // t104：每个维度多给一份「根层名字」，前端按钮只渲染它。
    'counts', 'dimensionLabels', 'dimensions', 'groupBy', 'multiTagNotes', 'note', 'regions', 'relations',
    'searchOnlyTags', 'space', 'spaces', 'ungrouped',
  ].sort())
  // 四个维度各有自己的根名，形状一致；文案里不出现内部字段名（t104）。
  assert.deepEqual(Object.keys(grouping.dimensionLabels).sort(), [...GRAPH_GROUP_BY].sort())
  for (const [dimension, entry] of Object.entries(grouping.dimensionLabels)) {
    assert.equal(typeof entry.root, 'string', `${dimension} 的 root`)
    assert.equal(typeof entry.rootCount, 'number', `${dimension} 的 rootCount`)
    assert.equal(typeof entry.text, 'string', `${dimension} 的 text`)
    assert.doesNotMatch(entry.text, /\b(tag|material|chapter|order|groupBy)\b/, `${dimension} 的文案不许出现内部字段名`)
  }
  for (const region of grouping.regions) {
    assert.equal(typeof region.id, 'string')
    assert.equal(typeof region.label, 'string')
    assert.equal(typeof region.count, 'number')
    assert.ok(Array.isArray(region.children), `${region.id} 的 children 必须是数组`)
    assert.ok(Array.isArray(region.notes))
  }
  for (const relation of grouping.relations) {
    assert.equal(typeof relation.from, 'string')
    assert.equal(typeof relation.to, 'string')
    assert.equal(typeof relation.count, 'number')
    assert.ok(relation.count > 0)
  }
}

test('the four dimensions are the only legal values, and the default is tag', async () => {
  assert.deepEqual([...GRAPH_GROUP_BY], ['tag', 'material', 'chapter', 'order'])
  assert.equal(parseGroupBy(''), 'tag')
  assert.equal(parseGroupBy('material'), 'material')
  assert.throws(
    () => parseGroupBy('weeks'),
    (error) => {
      assert.equal(error.code, 'bad-group-by')
      assert.deepEqual(error.allowed, ['tag', 'material', 'chapter', 'order'])
      assert.match(error.message, /groupBy 只能是 tag \/ material \/ chapter \/ order/)
      return true
    },
  )
  // graphPayload itself refuses, so no caller can ship an unknown key quietly.
  await withDb((db) => {
    note(db, 'a', { tags: ['统计力学'] })
    assert.throws(() => graphPayload(db, undefined, { groupBy: 'weeks' }), /groupBy 只能是/)
  })
})

test('all four dimensions return the same shape (one renderer, four keys)', async () => {
  await withDb((db) => {
    addMaterial(db, 'm1', { title: '统计力学讲义', orderLabel: 'week3' })
    addMaterial(db, 'm2', { title: '数学八年级', orderLabel: '第5讲' })
    note(db, 'a', { tags: ['统计力学/系综'], materialId: 'm1', page: 10 })
    note(db, 'b', { tags: ['统计力学/系综/微正则'], materialId: 'm1', page: 20 })
    note(db, 'c', { tags: [], materialId: 'm2', page: 50 })
    note(db, 'd', { tags: ['函数'], materialId: 'm2', page: 60 })
    note(db, 'orphan', { tags: [] })
    link(db, 'a', 'c')
    link(db, 'b', 'd')

    const outlines = new Map([['m1', outlineFor('m1', '统计力学讲义')], ['m2', outlineFor('m2', '数学八年级')]])
    for (const groupBy of GRAPH_GROUP_BY) {
      const payload = graphPayload(db, undefined, { groupBy, outlines })
      assert.equal(payload.groupBy, groupBy)
      assertSameShape(payload)
      const orphanRegion = payload.grouping.regions.find((region) => region.notes.includes('orphan'))
      assert.equal(orphanRegion.parentId, null)
      assert.equal(orphanRegion.ungrouped, groupBy !== 'chapter')
      assert.equal(payload.grouping.counts.noteCount, 5, `${groupBy} 图上的 note 数`)
      assert.equal(payload.grouping.counts.uniqueNotes, 5, `${groupBy} 的唯一 note 数`)
      // 每条边要么在块内，要么是一条跨块关系：不丢也不重复。
      const edgesTotal = payload.grouping.counts.insideEdges + payload.grouping.counts.relationEdges
      assert.equal(edgesTotal, 2, `${groupBy} 的边对不上：${JSON.stringify(payload.grouping.counts)}`)
      // 区域数是真数出来的，不是写死的。
      assert.equal(payload.grouping.counts.regions, payload.grouping.regions.length)
    }
  })
})

test('tag dimension nests by slash (t47) and keeps 未分组 outside every region', async () => {
  await withDb((db) => {
    note(db, 'a', { tags: ['统计力学/系综/微正则'] })
    note(db, 'b', { tags: ['统计力学/系综/正则'] })
    note(db, 'c', { tags: [] })
    const payload = graphPayload(db, undefined, { groupBy: 'tag' })
    const byLabel = new Map(payload.grouping.regions.map((region) => [region.label, region]))
    // 三层：统计力学 → 系综 → 微正则/正则
    assert.equal(byLabel.get('统计力学').count, 2)
    const ensemble = byLabel.get('系综')
    assert.equal(ensemble.children.length, 2)
    assert.equal(ensemble.count, 2)
    const ungrouped = payload.grouping.regions.find((region) => region.label === '未分组')
    assert.equal(ungrouped.count, 1)
    assert.equal(ungrouped.parentId, null)
    assert.deepEqual(ungrouped.children, [])
    // 未分组 不是任何区域的子块。
    for (const region of payload.grouping.regions) assert.ok(!region.children.includes(ungrouped.id))
  })
})

test('material dimension groups by source material, with 未分组 for notes without one', async () => {
  await withDb((db) => {
    addMaterial(db, 'm1', { title: '统计力学讲义' })
    addMaterial(db, 'm2', { title: '数学八年级' })
    note(db, 'a', { materialId: 'm1' })
    note(db, 'b', { materialId: 'm1' })
    note(db, 'c', { materialId: 'm2' })
    note(db, 'lonely', {})
    const payload = graphPayload(db, undefined, { groupBy: 'material' })
    const labels = payload.grouping.regions.map((region) => `${region.label}:${region.count}`).sort()
    assert.deepEqual(labels, ['数学八年级:1', '未分组:1', '统计力学讲义:2'].sort())
    assert.equal(payload.grouping.counts.groupedNotes, 3)
    assert.equal(payload.grouping.counts.ungroupedNotes, 1)
  })
})

test('chapter dimension keeps the outline and empty sections when chapter tags exist', async () => {
  await withDb((db) => {
    addMaterial(db, 'm1')
    note(db, 'a', { materialId: 'm1', page: 10, tags: ['week9'] })
    note(db, 'b', { materialId: 'm1', page: 95 })
    const outline = outlineFor('m1', 'm1')
    outline.chapters[0].sections = [
      { id: 'first', number: '1.1', title: 'First', page: 1, pageEnd: 20 },
      { id: 'second', number: '1.2', title: 'Second', page: 21, pageEnd: 40 },
    ]
    const payload = graphPayload(db, undefined, { groupBy: 'chapter', outlines: new Map([['m1', outline]]) })
    const { regions } = payload.grouping
    assert.deepEqual(regions.find((region) => region.id.endsWith('section:m1:1.1')).notes, ['a'])
    assert.equal(regions.find((region) => region.id.endsWith('section:m1:1.2')).count, 0)
    assert.deepEqual(regions.find((region) => region.id.endsWith('bucket:m1:outside')).notes, ['b'])
    assert.equal(regions.find((region) => region.parentId === null).count, 2)
  })
})

test('chapter tags use the first chapter-like segment and stay within their own book', () => {
  const tags = ['章节/第三章/3.2', '第3周', 'week3', 'Week 3', 'Lecture 5', 'L5', 'Ch.3', 'P.10']
  const materials = [{ id: 'm1', title: 'Book' }, { id: 'm2', title: 'Book' }]
  const notes = tags.map((tag, i) => ({ id: String(i), tags: [tag], source: { materialId: 'm1' } }))
  notes.push({ id: 'other', tags: ['week3'], source: { materialId: 'm2' } })
  const { regions } = groupingView({ groupBy: 'chapter', notes, materials })
  const chapters = regions.filter((region) => region.level === 2)
  assert.deepEqual(chapters.map((region) => region.label).sort(), ['第三章', ...tags.slice(1), 'week3'].sort())
  const weeks = chapters.filter((region) => region.label === 'week3')
  assert.equal(new Set(weeks.map((region) => region.parentId)).size, 2)
  assert.deepEqual(weeks.flatMap((region) => region.notes).sort(), ['2', 'other'])
})

test('chapter buckets sort week, decimal section, and Chinese chapter numbers naturally', () => {
  const ordered = ['3.2', '3.10', 'week2', 'week3', 'week10', '第二章', '第十章']
  const notes = ordered.map((label, i) => ({ id: String(i), tags: [label] })).reverse()
  const { regions } = groupingView({ groupBy: 'chapter', notes })
  const labels = regions.filter((region) => region.level === 2).map((region) => region.label)
  for (const [a, b] of [['3.2', '3.10'], ['week2', 'week3'], ['week3', 'week10'], ['第二章', '第十章']]) {
    assert.ok(labels.indexOf(a) >= 0 && labels.indexOf(a) < labels.indexOf(b))
  }
})

test('chapter dimension without an outline or chapter tags groups notes by book', async () => {
  await withDb((db) => {
    addMaterial(db, 'm1', { title: 'Book A' })
    addMaterial(db, 'm2', { title: 'Book B' })
    note(db, 'a', { materialId: 'm1' })
    note(db, 'b', { materialId: 'm2', tags: ['physics/optics'] })
    note(db, 'loose')
    const all = graphPayload(db, undefined)
    assert.deepEqual(all.grouping.dimensionLabels.chapter.roots.filter((name) => name.startsWith('Book')), ['Book A', 'Book B'])
    const { grouping } = graphPayload(db, undefined, { groupBy: 'chapter' })
    assert.equal(grouping.regions.length, 3)
    assert.ok(grouping.regions.every((region) => region.parentId === null && region.notes.length === 1))
    assert.equal(grouping.counts.groupedNotes, 3)
  })
})

test('order dimension uses the material ordering slot (week3 / 第5讲 / 日期)', async () => {
  await withDb((db) => {
    addMaterial(db, 'm1', { title: 'A', orderLabel: 'week3' })
    addMaterial(db, 'm2', { title: 'B', orderLabel: '第5讲' })
    addMaterial(db, 'm3', { title: 'C', orderKey: 20241007 })
    addMaterial(db, 'm4', { title: 'D' }) // 没有顺序位
    note(db, 'a', { materialId: 'm1' })
    note(db, 'b', { materialId: 'm2' })
    note(db, 'c', { materialId: 'm3' })
    note(db, 'd', { materialId: 'm4' })
    const payload = graphPayload(db, undefined, { groupBy: 'order' })
    const labels = payload.grouping.regions.map((region) => `${region.label}:${region.count}`).sort()
    assert.deepEqual(labels, ['20241007:1', 'week3:1', '未分组:1', '第5讲:1'].sort())
    assert.equal(payload.grouping.counts.ungroupedNotes, 1, '没有顺序位的那张必须落未分组')
  })
})

test('cross-region relation counts match the edge table in every dimension', async () => {
  await withDb((db) => {
    addMaterial(db, 'm1', { title: 'A', orderLabel: 'week3' })
    addMaterial(db, 'm2', { title: 'B', orderLabel: 'week4' })
    note(db, 'a1', { tags: ['统计力学/系综'], materialId: 'm1', page: 10 })
    // t52: 只有含 `/` 的 tag 才分组，裸 tag 只作检索——所以这里全用带斜杠的。
    note(db, 'a2', { tags: ['统计力学/热力学'], materialId: 'm1', page: 55 })
    note(db, 'b1', { tags: ['量子力学/波函数'], materialId: 'm2', page: 10 })
    note(db, 'b2', { tags: [], materialId: 'm2', page: 60 })
    // 4 条边：a1→b1（跨 tag/跨资料/跨章）、a1→a2（同资料、跨章）、b1→b2（同资料同章？
    // b1 第1章、b2 第2章 → 跨章）、a2→b1（跨 tag/跨资料）。
    link(db, 'a1', 'b1')
    link(db, 'a1', 'a2')
    link(db, 'b1', 'b2')
    link(db, 'a2', 'b1')

    const outlines = new Map([['m1', outlineFor('m1', 'A')], ['m2', outlineFor('m2', 'B')]])
    for (const groupBy of GRAPH_GROUP_BY) {
      const payload = graphPayload(db, undefined, { groupBy, outlines })
      const relations = new Map(payload.grouping.relations.map((relation) => [`${relation.from}→${relation.to}`, relation.count]))
      const total = payload.grouping.counts.relationEdges
      const inside = payload.grouping.counts.insideEdges
      assert.equal(total + inside, 4, `${groupBy}: 4 条边不能丢`)
      // 手工核对 material 维度：m1 ↔ m2 的边是 a1→b1、a2→b1 = 2，
      // a1→a2 在 m1 内部、b1→b2 在 m2 内部。
      if (groupBy === 'material') {
        assert.equal(inside, 2, 'm1 内部 1 条 + m2 内部 1 条')
        assert.deepEqual([...relations.values()], [2])
        assert.equal(relations.get('region:material:m1→region:material:m2'), 2)
      }
      if (groupBy === 'order') {
        // week3 ↔ week4 的跨块边同样是那 2 条。
        assert.equal(relations.get('region:order:m1→region:order:m2'), 2)
        assert.equal(inside, 2)
      }
      if (groupBy === 'chapter') {
        // A 書第1章 a1 / 第2章 a2；B 書第1章 b1 / 第2章 b2 → 全是跨块边。
        assert.equal(inside, 0)
        assert.equal(total, 4)
      }
      if (groupBy === 'tag') {
        // a1 系综 → b1 波函数（1）、a2 热力学 → b1 波函数（1）、
        // b1 波函数 → b2 未分组（1）、a1 系综 → a2 热力学（1）：四条都跨块。
        assert.equal(total, 4)
        assert.equal(inside, 0)
      }
      // Every edge is accounted for: either a cross-region relation or inside one.
      assert.ok(total + inside === 4)
    }
  })
})

test('all grouping dimensions count the complete scope', async () => {
  await withDb((db) => {
    addMaterial(db, 'm1', { title: 'A' })
    for (let index = 1; index <= 80; index += 1) {
      note(db, `n${String(index).padStart(3, '0')}`, { tags: ['函数'], materialId: 'm1' })
    }
    for (const groupBy of GRAPH_GROUP_BY) {
      const payload = graphPayload(db, undefined, { groupBy })
      assert.equal(payload.nodes.length, 80, groupBy)
      assert.equal(payload.grouping.counts.noteCount, 80)
      assert.equal(payload.grouping.counts.uniqueNotes, 80)
      assert.equal(payload.grouping.counts.universe, 80)
      assert.equal(payload.grouping.counts.omitted, 0)
      assert.match(payload.grouping.note, /没有图外的/)
      assert.equal(payload.grouping.counts.regions, payload.grouping.regions.length)
    }
  })
})

test('the HTTP route takes ?groupBy= and refuses an unknown value with the list', async () => {
  await withDb(async (db) => {
    note(db, 'a', { tags: ['统计力学'] })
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
      return { status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    }
    const ok = await call('/study-notes/graph?groupBy=material')
    assert.equal(ok.status, 200)
    assert.equal(ok.json.groupBy, 'material')
    assert.deepEqual(ok.json.grouping.regions.map((region) => region.label), ['未分组'])

    const bad = await call('/study-notes/graph?groupBy=weeks')
    assert.equal(bad.status, 400)
    assert.equal(bad.json.code, 'bad-group-by')
    assert.deepEqual(bad.json.allowed, ['tag', 'material', 'chapter', 'order'])

    const fallback = await call('/study-notes/graph')
    assert.equal(fallback.json.groupBy, 'tag', '默认按知识点分组')
  })
})
