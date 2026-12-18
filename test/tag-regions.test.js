/**
 * t47: nested tag regions (`统计力学/系综/微正则`), at most three levels.
 *
 * Design §4.1.2.2. The rules under test:
 *  1. parent/child comes from the slash prefix — no hierarchy table;
 *  2. at most three levels; a deeper tag is **refused with a reason**, never
 *     silently flattened;
 *  3. one parent per tag (prefix), and an explicit conflicting override is
 *     rejected;
 *  4. zoom tiers and nesting levels correspond one-to-one, and notes only appear
 *     after the third level;
 *  5. the layout is level-independent: a note has one absolute position;
 *  6. cross-region relations survive every level, with "组内 N · 图外 M";
 *  7. 「未分类」is always a top-level region.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { SCHEMA_TABLES } from '../src/db.js'
import { regionLayout } from '../src/graph-layout.js'
import {
  REGION_ZOOM_TIERS,
  UNCLASSIFIED_TAG,
  buildRegionTree,
  regionView,
  tagPath,
  tagSegments,
} from '../src/graph-views.js'

/** One note with the tag the hierarchy cares about. */
function note(id, tag) {
  return { id, title: `笔记 ${id}`, tags: tag === null ? [] : [tag] }
}

test('slashes make the hierarchy: parent is the prefix, no table involved', () => {
  assert.deepEqual(tagSegments('统计力学/系综/微正则'), ['统计力学', '系综', '微正则'])
  assert.deepEqual(tagSegments('统计力学//系综/'), ['统计力学', '系综'], '多余斜杠只是笔误')
  assert.deepEqual(tagPath('统计力学/系综/微正则').levels, ['统计力学', '统计力学/系综', '统计力学/系综/微正则'])

  const tree = buildRegionTree([
    note('n1', '统计力学/系综/微正则'),
    note('n2', '统计力学/系综/正则'),
    note('n3', '统计力学/热力学第一定律'),
  ])
  const micro = tree.regions.get('统计力学/系综/微正则')
  assert.equal(micro.parentId, 'region:统计力学/系综')
  assert.equal(tree.regions.get('统计力学/系综').parentId, 'region:统计力学')
  assert.equal(tree.regions.get('统计力学').parentId, null)
  // Cumulative counts roll up through the prefix chain.
  const view = regionView({ notes: [note('n1', '统计力学/系综/微正则'), note('n2', '统计力学/系综/正则')], edges: [] })
  const top = view.levels[0].regions.find((region) => region.path === '统计力学')
  assert.equal(top.noteCount, 2)
  assert.equal(top.childCount, 1)
  // No hierarchy table: the schema only gains no new table for this.
  assert.deepEqual(
    Object.keys(SCHEMA_TABLES).filter((name) => /region|hierarchy|tag_tree/i.test(name)),
    [],
    '不许为层级新建表',
  )
})

test('there is no depth limit: a fourth and fifth level just nest (t52)', () => {
  // The old `MAX_REGION_DEPTH = 3` + `too-deep` branch is gone: how deep a tag is
  // is a fact about the tag, not something to refuse.
  assert.deepEqual(tagPath('统计力学/系综/微正则/配分函数').levels, [
    '统计力学',
    '统计力学/系综',
    '统计力学/系综/微正则',
    '统计力学/系综/微正则/配分函数',
  ])
  const view = regionView({
    notes: [note('deep', '统计力学/系综/微正则/配分函数/有效态'), note('ok', '统计力学/系综')],
    edges: [],
  })
  assert.equal(view.hierarchy.violations.length, 0, '层数不再是违规')
  assert.equal(view.maxDepth, 5)
  assert.equal(view.levels.length, 5)
  assert.deepEqual(view.levels[4].regions.map((region) => region.path), ['统计力学/系综/微正则/配分函数/有效态'])
  // Every level gets a zoom tier, and note dots stay last.
  assert.deepEqual(view.zoom.tiers.map((tier) => tier.level), [1, 2, 3, 4, 5, 6])
  assert.equal(view.zoom.tiers.at(-1).showsNotes, true)
  assert.equal(view.unclassified.noteCount, 0, '深层 tag 的 note 不该掉进未分类')
})

test('one parent per tag: a conflicting override is rejected', () => {
  assert.throws(
    () => tagPath('统计力学/系综', { overrides: { '统计力学/系综': '量子力学' } }),
    (error) => {
      assert.equal(error.code, 'multi-parent')
      assert.match(error.message, /父只能是前缀/)
      return true
    },
  )
  assert.throws(
    () => tagPath('热力学', { overrides: { 热力学: '统计力学' } }),
    (error) => {
      assert.equal(error.code, 'multi-parent')
      assert.match(error.message, /第一层/)
      return true
    },
  )
  // An override that agrees with the prefix is harmless.
  assert.equal(tagPath('统计力学/系综', { overrides: { '统计力学/系综': '统计力学' } }).tag, '统计力学/系综')
})

test('zoom tiers and nesting levels correspond one-to-one, notes come last', () => {
  assert.deepEqual(REGION_ZOOM_TIERS.map((tier) => tier.level), [1, 2, 3, 4])
  assert.deepEqual(REGION_ZOOM_TIERS.map((tier) => tier.showsNotes), [false, false, false, true])
  // Thresholds increase, and only the last tier is open-ended.
  const thresholds = REGION_ZOOM_TIERS.map((tier) => tier.upToZoom)
  assert.deepEqual(thresholds.slice(0, -1), [0.75, 1.4, 2.0])
  assert.equal(thresholds.at(-1), null)

  const view = regionView({ notes: [note('n1', '统计力学/系综/微正则'), note('n2', '量子力学/波函数')], edges: [] })
  assert.equal(view.maxDepth, 3)
  assert.deepEqual(view.levels.map((level) => level.level), [1, 2, 3])
  for (const level of view.levels) {
    assert.equal(level.showsNotes, false, '前三层不画 note 点')
    assert.equal(level.noteNodesVisible, false)
  }
  assert.match(view.zoom.note, /一一对应/)
  assert.deepEqual(view.zoom.tiers.map((tier) => tier.level), [1, 2, 3, 4])
  // Level 1 only shows top regions; deeper regions only appear at their level.
  assert.deepEqual(view.levels[0].regions.map((region) => region.path).sort(), ['统计力学', '量子力学'])
  // 「量子力学/波函数」只有两层，所以第 2 层只有它和 统计力学/系综。
  assert.deepEqual(view.levels[1].regions.map((region) => region.path).sort(), ['统计力学/系综', '量子力学/波函数'])
  // 第三层只有 统计力学/系综/微正则。
  assert.deepEqual(view.levels[2].regions.map((region) => region.path).sort(), ['统计力学/系综/微正则'])
  assert.deepEqual(view.levels[2].regions.map((region) => region.path).sort(), ['统计力学/系综/微正则'])
})

test('layout is level-independent: one absolute position per note and per box', () => {
  const notes = [
    note('n1', '统计力学/系综/微正则'),
    note('n2', '统计力学/系综/正则'),
    note('n3', '统计力学/热力学'),
    note('zz', null),
  ]
  const view = regionView({ notes, edges: [] })
  const layout = regionLayout({
    regions: view.regions.map((region) => ({ ...region, noteIds: view.noteIdsByRegion[region.id] })),
    noteIdsByRegion: view.noteIdsByRegion,
  })
  // Every note with a tag has a position, and it does not depend on the level:
  // the same map is reused for every tier, so positions cannot differ.
  for (const id of ['n1', 'n2', 'n3', 'zz']) assert.ok(layout.notes[id], `${id} 必须有坐标`)
  const again = regionLayout({
    regions: view.regions.map((region) => ({ ...region, noteIds: view.noteIdsByRegion[region.id] })),
    noteIdsByRegion: view.noteIdsByRegion,
  })
  assert.deepEqual(again.notes, layout.notes, '同输入同坐标（确定性）')
  // Nested boxes really contain their children.
  const parent = layout.boxes['region:统计力学/系综']
  const child = layout.boxes['region:统计力学/系综/微正则']
  assert.ok(child.x >= parent.x && child.y >= parent.y)
  assert.ok(child.x + child.width <= parent.x + parent.width + 1, '子框不越界')
  assert.ok(child.y + child.height <= parent.y + parent.height + 1, '子框不越界')
  // Notes sit inside their own deepest box.
  const leaf = layout.boxes['region:统计力学/系综/微正则']
  const point = layout.notes.n1
  assert.ok(point.x >= leaf.x && point.x <= leaf.x + leaf.width)
  assert.ok(point.y >= leaf.y && point.y <= leaf.y + leaf.height)
})

test('cross-region relations survive every level, with real counts', () => {
  const notes = [
    note('a1', '统计力学/系综/微正则'),
    note('a2', '统计力学/系综/正则'),
    note('b1', '量子力学/波函数'),
    note('b2', '量子力学/波函数'),
    note('u1', null),
  ]
  const edges = [
    { from: 'a1', to: 'b1' }, // crosses 统计力学 ↔ 量子力学
    { from: 'a2', to: 'b2' }, // same pair again → count 2 at level 1
    { from: 'a1', to: 'a2' }, // inside 统计力学/系综 at level 2
    { from: 'u1', to: 'a1' }, // unclassified ↔ 统计力学
  ]
  const view = regionView({ notes, edges })

  const top = view.levels[0].relations
  const statToQuantum = top.find((relation) => relation.from === 'region:统计力学' && relation.to === 'region:量子力学')
  assert.equal(statToQuantum.count, 2, '两条跨片边在 L1 聚合成一条粗线，条数真实')
  const unclassifiedLine = top.find((relation) => relation.from === 'region:未分类' || relation.to === 'region:未分类')
  assert.ok(unclassifiedLine, '未分类的关系也不丢')

  // Level 2 attributes the same edges to the deeper regions — nothing is lost.
  const level2 = view.levels[1].relations
  const deep = level2.find(
    (relation) => relation.from === 'region:统计力学/系综' && relation.to === 'region:量子力学/波函数',
  )
  assert.ok(deep, `L2 应该看到 统计力学/系综 ↔ 量子力学/波函数，实际 ${JSON.stringify(level2)}`)
  // a1 (微正则) → b1 (波函数) 与 a2 (正则) → b2 (波函数) 在 L2 都归到这对区域。
  assert.equal(deep.count, 2)

  // …and the inside/outside numbers are per region, with the wording the UI shows.
  const stat = view.levels[0].regions.find((region) => region.path === '统计力学')
  // a1→a2 lives inside 统计力学 at this level; the two cross edges go outside.
  assert.equal(stat.insideRelations, 1)
  // Three edges leave it: a1→b1, a2→b2, and u1→a1 (未分类 is a region too).
  assert.equal(stat.outsideRelations, 3)
  assert.match(stat.relationsNote, /组内关系 \d+ 条 · 通向图外 \d+ 条/)
  const micro = view.levels[2].regions.find((region) => region.path === '统计力学/系综/微正则')
  // At level 3 the edges to 正则 / 量子力学/波函数 / 未分类 all count as "outside".
  assert.equal(micro.insideRelations, 0)
  assert.equal(micro.outsideRelations, 3)
  assert.equal(micro.relationsNote, '组内关系 0 条 · 通向图外 3 条')
})

test('「未分类」is always a top-level region, never inside another one', () => {
  const view = regionView({
    // t52: a deep tag is no longer a violation, so only the two untagged notes
    // (and a bare `无/` typo tag would be search-only) land in 未分类.
    notes: [note('u1', null), note('u2', null), note('a1', '统计力学/系综'), note('deep', '统计力学/系综/微正则/配分函数')],
    edges: [],
  })
  const unclassified = view.levels[0].regions.find((region) => region.path === UNCLASSIFIED_TAG)
  assert.ok(unclassified, '未分类 必须在第 1 层出现')
  assert.equal(unclassified.parentId, null)
  assert.equal(unclassified.level, 1)
  assert.equal(unclassified.isUnclassified, true)
  assert.equal(unclassified.noteCount, 2, '两张没有 tag；深层 tag 正常就近成树')
  // No other region may claim it as a child.
  for (const level of view.levels) {
    for (const region of level.regions) {
      assert.ok(!region.childIds.includes('region:未分类'), `${region.path} 不能把未分类当子区域`)
    }
  }
  assert.deepEqual(view.unclassified.noteIds.sort(), ['u1', 'u2'])
  assert.match(view.unclassified.note, /不会塞进别人的区域/)
})

test('the tag view carries the nested regions (payload-level)', async () => {
  const { buildGraphViews } = await import('../src/graph-views.js')
  const rows = [
    { id: 'a', tags: ['统计力学/系综/微正则'], title: 'A' },
    { id: 'b', tags: ['统计力学/系综/正则'], title: 'B' },
    { id: 'c', tags: ['量子力学/波函数'], title: 'C' },
    { id: 'd', tags: [], title: 'D' },
  ]
  const view = buildGraphViews({
    notes: rows.map((row) => ({
      id: row.id,
      title: row.title,
      tags: row.tags,
      source: {},
      createdAt: '2026-11-08T09:00:00.000Z',
      updatedAt: '2026-11-08T09:00:00.000Z',
    })),
    materials: [],
    edges: [{ from: 'a', to: 'c' }],
    outlines: new Map(),
  })
  const regions = view.tags.regions
  assert.equal(regions.maxDepth, 3)
  assert.deepEqual(regions.levels.map((level) => level.level), [1, 2, 3])
  assert.ok(regions.zoom.tiers.length === 4)
  // Every note (including the untagged one) has a position in the shared layout.
  for (const id of ['a', 'b', 'c', 'd']) assert.ok(view.tags.regionLayout.notes[id], `${id} 要有坐标`)
  assert.ok(Object.keys(view.tags.regionLayout.boxes).length >= 4)
  // The chapter/tags/relations contract is untouched.
  assert.deepEqual(Object.keys(view), ['chapter', 'tags', 'relations'])
  assert.ok(Array.isArray(view.tags.dimensions) && view.tags.dimensions.length === 3)
})

test('500 notes: three levels, real counts, and the numbers the panel reports', () => {
  // 500 notes: 统计力学 (300, three levels), 量子力学 (120, two levels),
  // 热力学 (60, one level), and 20 untagged.
  const notes = []
  const edges = []
  let index = 0
  const add = (count, tagFor) => {
    for (let offset = 0; offset < count; offset += 1) {
      index += 1
      const id = `n${String(index).padStart(3, '0')}`
      notes.push(note(id, tagFor(offset)))
    }
  }
  const ensembles = ['系综/微正则', '系综/正则', '系综/巨正则']
  add(300, (offset) => `统计力学/${ensembles[offset % 3]}`)
  add(120, (offset) => (offset % 2 === 0 ? '量子力学/波函数' : '量子力学/算符'))
  add(60, () => '热力学/第一定律')
  add(20, () => null)
  // Edges: 50 inside 统计力学, 40 across 统计力学 ↔ 量子力学, 10 from 未分类.
  const statIds = notes.filter((entry) => entry.tags[0]?.startsWith('统计力学')).map((entry) => entry.id)
  const quantumIds = notes.filter((entry) => entry.tags[0]?.startsWith('量子力学')).map((entry) => entry.id)
  const untagged = notes.filter((entry) => entry.tags.length === 0).map((entry) => entry.id)
  for (let i = 0; i < 50; i += 1) edges.push({ from: statIds[i], to: statIds[i + 1] })
  for (let i = 0; i < 40; i += 1) edges.push({ from: statIds[i], to: quantumIds[i] })
  for (let i = 0; i < 10; i += 1) edges.push({ from: untagged[i], to: statIds[i] })

  const view = regionView({ notes, edges })
  assert.equal(view.hierarchy.noteCount, 500)
  // Level 1: 统计力学 / 量子力学 / 热力学 / 未分类 — four regions, 500 notes.
  const level1 = view.levels[0]
  assert.equal(level1.regionCount, 4)
  assert.equal(level1.regions.reduce((sum, region) => sum + region.noteCount, 0), 500)
  assert.equal(level1.regions.find((region) => region.path === '统计力学').noteCount, 300)
  assert.equal(level1.regions.find((region) => region.path === UNCLASSIFIED_TAG).noteCount, 20)
  // Level 2: 统计力学/系综（其三个子块在第 3 层）+ 量子力学两支 + 热力学。
  assert.deepEqual(
    view.levels[1].regions.map((region) => region.path).sort(),
    ['热力学/第一定律', '统计力学/系综', '量子力学/波函数', '量子力学/算符'],
  )
  // Level 3: only the third level of 统计力学/系综 exists.
  assert.deepEqual(view.levels[2].regions.map((region) => region.path).sort(), ['统计力学/系综/巨正则', '统计力学/系综/正则', '统计力学/系综/微正则'].sort())
  // Relations: the 40 cross edges exist at every level, aggregated upward.
  const crossL1 = view.levels[0].relations.find((relation) => relation.from === 'region:统计力学' && relation.to === 'region:量子力学')
  assert.equal(crossL1.count, 40)
  // The honest invariant across levels: every edge is still accounted for, either
  // inside one region (insideRelations) or as a region↔region line.
  const accounted = (level) => level.relations.reduce((sum, relation) => sum + relation.count, 0)
    + level.regions.reduce((sum, region) => sum + region.insideRelations, 0)
  for (const level of view.levels) assert.equal(accounted(level), 100, `L${level.level} 的 100 条边不能丢`)
  // Aggregation depth changes how they are grouped: inside at L1/L2, split at L3.
  assert.equal(view.levels[0].relationCount, 50)
  assert.equal(view.levels[1].relationCount, 50)
  assert.equal(view.levels[2].relationCount, 100)
  // Inside/outside per region, with the exact sentence the UI shows.
  const stat = view.levels[0].regions.find((region) => region.path === '统计力学')
  assert.equal(stat.insideRelations, 50)
  assert.equal(stat.outsideRelations, 50, '40 条跨到量子力学 + 10 条来自未分类')
  assert.equal(stat.relationsNote, '组内关系 50 条 · 通向图外 50 条')
  // Unclassified relations are visible too, never swallowed.
  assert.ok(view.levels[0].relations.some((relation) => relation.from === 'region:未分类' || relation.to === 'region:未分类'))
  // Deterministic layout for 500 notes: one position each.
  const layout = regionLayout({
    regions: view.regions.map((region) => ({ ...region, noteIds: view.noteIdsByRegion[region.id] })),
    noteIdsByRegion: view.noteIdsByRegion,
  })
  assert.equal(Object.keys(layout.notes).length, 500)
  const twice = regionLayout({
    regions: view.regions.map((region) => ({ ...region, noteIds: view.noteIdsByRegion[region.id] })),
    noteIdsByRegion: view.noteIdsByRegion,
  })
  assert.deepEqual(twice.notes, layout.notes, '500 张也必须确定性')
})
