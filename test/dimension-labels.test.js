/**
 * t104：图谱维度按钮的文案**按数据走**，不按前端写死的表。
 *
 * 用户 2026-11-08：「确切来说是按照数据走」「按知识点是死的固定的」。
 * 所以这里盯四件事：
 * 1. Host 给每个维度一份根层名字（该维度第一层区域的实际 label）；
 * 2. 单根 → 就写那个名字；多根 → 「首根 等 N 个」；零根 → 「未分组」；
 * 3. 改数据（tag / 书名）→ 文案跟着改（证明不是写死）；
 * 4. 前端不再有映射表，且文案里不出现内部字段名。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { GRAPH_GROUP_BY } from '../src/notes.js'
import { graphPayload } from '../src/graph-route.js'

const NOW = '2026-11-08T09:00:00.000Z'

/**
 * @param {(ctx: { db: any }) => void} body
 * @param {(db: any) => void} [seed]
 */
function withDb(body, seed) {
  const db = openDatabase(':memory:')
  try {
    if (seed !== undefined) seed(db)
    body({ db })
  } finally {
    db.close()
  }
}

function material(db, id, title) {
  db.prepare(`INSERT INTO materials (id, path, sha256, size, format, title, status, page_count, created_at, updated_at)
    VALUES (?, ?, 'sha', 1, 'pdf', ?, 'parsed', 100, ?, ?)`).run(id, `/books/${id}.pdf`, title, NOW, NOW)
}

function note(db, id, tags = [], materialId = null, page = 10) {
  // 章节维度要靠 page 才能落到「书 → 章」，所以带页号（真实 note 都带）。
  insertNote(db, { id, title: `note ${id}`, tags, sourceMaterialId: materialId, sourcePage: page, now: NOW })
}

/** 最小大纲：章节维度要有「书 → 章」才能拿到根名（与真库一致：解析过的资料才进章节树）。 */
function outlineFor(materialId, title) {
  return {
    materialId,
    title,
    pageCount: 100,
    chapters: [{ id: `${materialId}:ch:1`, number: 1, title: '第一章 绪论', page: 1, pageEnd: 40, sections: [] }],
  }
}

/** @param {any} db @param {Map<string, any>} [outlines] */
const labels = (db, outlines = new Map()) => graphPayload(db, undefined, { outlines }).grouping.dimensionLabels

function outlinesFor(...pairs) {
  return new Map(pairs.map(([id, title]) => [id, outlineFor(id, title)]))
}

test('each dimension’s button text is its own root layer, not one shared word', () => {
  withDb(({ db }) => {
    const payload = graphPayload(db, undefined, {})
    const labels = payload.grouping.dimensionLabels
    assert.deepEqual(Object.keys(labels).sort(), [...GRAPH_GROUP_BY].sort())
    // 四个维度各有自己的名字：tag 取 tag 第一段、资料/章节取书名、顺序取顺序标签。
    for (const dimension of GRAPH_GROUP_BY) {
      assert.equal(typeof labels[dimension].text, 'string')
      assert.ok(labels[dimension].text.length > 0, `${dimension} 必须有文案`)
    }
  }, (db) => {
    material(db, 'm1', '统计力学讲义')
    db.prepare("UPDATE materials SET order_label = '第5讲' WHERE id = 'm1'").run()
    note(db, 'a', ['统计力学/系综'], 'm1')
  })
})

test('single root → just the name; the name comes from the data', () => {
  withDb(({ db }) => {
    const text = labels(db, outlinesFor(['m1', '统计力学讲义']))
    assert.equal(text.tag.text, '统计力学', 'tag 维度取 tag 第一段')
    assert.equal(text.tag.rootCount, 1)
    assert.equal(text.material.text, '统计力学讲义', '资料维度取书名')
    assert.equal(text.chapter.text, '统计力学讲义', '章节维度取书名（章节树的根）')
    assert.equal(text.order.text, '第5讲', '顺序维度取顺序标签')
    for (const dimension of GRAPH_GROUP_BY) {
      assert.doesNotMatch(text[dimension].text, /等 \d+ 个/, `${dimension} 只有一个根时不该写「等 N 个」`)
    }
  }, (db) => {
    material(db, 'm1', '统计力学讲义')
    db.prepare("UPDATE materials SET order_label = '第5讲' WHERE id = 'm1'").run()
    note(db, 'a', ['统计力学/系综'], 'm1')
  })
})

test('multiple roots → 首根 等 N 个, with N taken from the data', () => {
  withDb(({ db }) => {
    const text = labels(db)
    assert.equal(text.tag.rootCount, 2)
    assert.match(text.tag.text, /^.+ 等 2 个$/)
    // 首根是排序后的第一个（数据决定，不写死）。
    assert.equal(text.tag.root, text.tag.roots[0])
  }, (db) => {
    material(db, 'm1', '统计力学讲义')
    note(db, 'a', ['统计力学/系综'], 'm1')
    note(db, 'b', ['量子力学/波函数'], 'm1')
  })
})

test('zero roots → 未分组 (and never an internal field name)', () => {
  withDb(({ db }) => {
    const text = labels(db)
    for (const dimension of ['tag', 'material', 'order']) {
      assert.equal(text[dimension].text, '未分组', `${dimension} 没有根时写未分组`)
      assert.equal(text[dimension].rootCount, 0)
    }
    for (const dimension of GRAPH_GROUP_BY) {
      assert.doesNotMatch(text[dimension].text, /\b(tag|material|chapter|order|groupBy)\b/)
    }
  }, (db) => {
    note(db, 'bare', [])
  })
})

test('change the data → the button changes (proves it is not hardcoded)', () => {
  withDb(({ db }) => {
    const outlines = outlinesFor(['m1', '统计力学讲义'])
    const before = labels(db, outlines)
    assert.equal(before.tag.text, '热力学')
    // 改 tag 第一段：按钮跟着变。
    db.prepare("UPDATE notes SET tags = ? WHERE id = 'a'").run(JSON.stringify(['统计力学/系综']))
    const afterTag = labels(db, outlines)
    assert.equal(afterTag.tag.text, '统计力学')
    assert.notEqual(afterTag.tag.text, before.tag.text)
    // 改书名：资料与章节两个维度都跟着变。
    db.prepare("UPDATE materials SET title = '统计力学讲义（第二版）' WHERE id = 'm1'").run()
    const afterTitle = labels(db, outlinesFor(['m1', '统计力学讲义（第二版）']))
    assert.equal(afterTitle.material.text, '统计力学讲义（第二版）')
    assert.equal(afterTitle.chapter.text, '统计力学讲义（第二版）')
  }, (db) => {
    material(db, 'm1', '统计力学讲义')
    note(db, 'a', ['热力学/第一定律'], 'm1')
  })
})

test('client renders 「维度词：数据名」 for all four dimensions (extracted from the real source)', () => {
  // 抽取 client.js 里 `#region dimension-label` 那一段真实源码来跑，不复制实现。
  const client = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')
  const start = client.indexOf('// #region dimension-label')
  const end = client.indexOf('// #endregion dimension-label')
  assert.ok(start > 0 && end > start, 'client 里要有 dimension-label 区段')
  const label = new Function(`${client.slice(start, end)}; return dimensionButtonLabel`)()
  const labels = {
    tag: { text: '电学 等 2 个' },
    material: { text: '数学八年级下册 等 2 个' },
    chapter: { text: '数学八年级下册 等 2 个' },
    order: { text: '期末前' },
  }
  assert.equal(label('tag', labels), '知识点：电学 等 2 个')
  assert.equal(label('material', labels), '资料：数学八年级下册 等 2 个')
  // t105 的核心：资料与章节**必须不一样**（前缀不同），名字可以一样。
  assert.equal(label('chapter', labels), '章节：数学八年级下册 等 2 个')
  assert.notEqual(label('chapter', labels), label('material', labels), '资料与章节要能一眼区分')
  assert.equal(label('order', labels), '顺序：期末前')

  // 数据一变，按钮跟着变（前缀不变，名字变）。
  assert.equal(label('tag', { tag: { text: '统计力学' } }), '知识点：统计力学')
  assert.equal(label('material', { material: { text: '物理九年级下册' } }), '资料：物理九年级下册')

  // 缺数据时只回退「未分组」，仍然带前缀。
  assert.equal(label('tag', undefined), '知识点：未分组')
})

test('client.js renders 「维度词：数据名」 and has no dimension→content map', () => {
  const client = fs.readFileSync(path.join(import.meta.dirname, '..', 'client.js'), 'utf8')
  // 旧的「维度 → 内容」映射表仍然不许回来（t104）。
  assert.equal(client.includes("tag: '按知识点'"), false, 'client 不许再有维度→内容的映射表')
  assert.equal(client.includes("material: '按资料文件'"), false)

  // t105：只多一列**前缀**（固定界面词），四个词就是验收要求的那四个。
  const prefix = /const DIMENSION_PREFIX = \{ tag: '([^']+)', material: '([^']+)', chapter: '([^']+)', order: '([^']+)' \}/.exec(client)
  assert.ok(prefix !== null, '必须有前缀常量')
  assert.deepEqual(prefix.slice(1), ['知识点', '资料', '章节', '顺序'])
  // 拼接处 = 前缀 + 「：」 + 数据名（t105 起走一个纯函数，便于上面那条用例抽出来跑）。
  assert.ok(client.includes('dimensionButtonLabel(entry'), '按钮要调拼接函数')
  assert.ok(client.includes("`${prefix}：${name}`"), '函数体就是「前缀：名字」')
  assert.ok(client.includes("labels?.[entry]?.text ?? '未分组'"), '缺数据才回退「未分组」')
  // 按钮文案只能来自 payload。
  assert.ok(client.includes('dimensionLabels'), 'client 必须读 Host 给的 dimensionLabels')
  // 不许把内部维度名直接印到界面上。
  assert.equal(/\[entry\] \?\? entry/.test(client), false, '回退时不许把内部字段名印出来')
})
