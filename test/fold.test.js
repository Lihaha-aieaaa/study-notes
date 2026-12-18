/**
 * Three-level folding (design §4.1.2.2): which URL a fold state asks for and
 * which kinds of node that level draws.
 *
 * Like the search rules, the fold rules live in one marked block
 * (`// #fold:begin` … `// #fold:end`) and this test runs **that text**.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

const begin = source.indexOf('// #fold:begin')
const end = source.indexOf('// #fold:end')
assert.ok(begin !== -1 && end > begin, 'client.js must keep the marked #fold block')

const rules = (() => {
  const block = source.slice(source.indexOf('\n', begin) + 1, end)
  const factory = new Function(
    `${block}\nreturn { graphRequestUrl, foldLevel, nodesForFold, sectionFoldLabel, clusterRegion, zoomTier, DEFAULT_GRAPH_VIEW, viewStateOf, zoomTiersOf, tierForLevel, visibleRegions, edgesForDisplay, edgeEvidence, regionShare, regionOfNote, emptyResultMessage }`,
  )
  return factory()
})()

/** A tiny book: one chapter, two sections, three notes. */
const NODES = [
  { id: 'book:b1', kind: 'book', label: '数学八年级下册', parentId: null },
  { id: 'chapter:b1:24', kind: 'chapter', label: '第二十四章 勾股定理', parentId: 'book:b1', noteCount: 3 },
  { id: 'section:b1:24.1', kind: 'section', label: '24.1 勾股定理', parentId: 'chapter:b1:24', noteCount: 2 },
  { id: 'section:b1:24.2', kind: 'section', label: '24.2 勾股定理的逆定理', parentId: 'chapter:b1:24', noteCount: 1 },
  { id: 'note:a', kind: 'note', noteId: 'a', label: '甲', parentId: 'section:b1:24.1' },
  { id: 'note:b', kind: 'note', noteId: 'b', label: '乙', parentId: 'section:b1:24.1' },
  { id: 'note:c', kind: 'note', noteId: 'c', label: '丙', parentId: 'section:b1:24.2' },
]

test('the default request asks for no scope at all', () => {
  assert.equal(rules.graphRequestUrl({}), '/study-notes/graph')
  assert.equal(rules.graphRequestUrl({ materialId: '', query: '  ' }), '/study-notes/graph')
})

test('a material is a scope, and a query is a scope that wins over it', () => {
  assert.equal(rules.graphRequestUrl({ materialId: 'abc123' }), '/study-notes/graph?materialId=abc123')
  assert.equal(rules.graphRequestUrl({ query: '勾股' }), '/study-notes/graph?query=' + encodeURIComponent('勾股'))
  assert.equal(
    rules.graphRequestUrl({ materialId: 'abc123', query: '勾股' }),
    '/study-notes/graph?query=' + encodeURIComponent('勾股'),
  )
})

test('the graph URL carries all selected roots and omits an empty selection', () => {
  const url = new URL(rules.graphRequestUrl({ roots: ['凝聚态', '天体'], groupBy: 'tag' }), 'http://localhost')
  assert.equal(url.searchParams.get('roots'), '凝聚态,天体')
  assert.equal(url.searchParams.get('groupBy'), 'tag')
  assert.equal(rules.graphRequestUrl({ roots: [] }), '/study-notes/graph')
  const comma = new URL(rules.graphRequestUrl({ roots: ['a,b', '天体'] }), 'http://localhost')
  assert.deepEqual(comma.searchParams.getAll('roots[]'), ['a,b', '天体'])
})

test('the level follows the state, never the data', () => {
  assert.equal(rules.foldLevel({}), 'L0')
  assert.equal(rules.foldLevel({ openSection: 'section:b1:24.1' }), 'L1')
  assert.equal(rules.foldLevel({ openSection: 'section:b1:24.1', query: '勾股' }), 'L2')
  assert.equal(rules.foldLevel({ query: '   ' }), 'L0', 'a blank box is not a search')
})

test('L0 draws structure only — no note scatter, even with three notes', () => {
  const drawn = rules.nodesForFold(NODES, { level: 'L0' })
  assert.deepEqual(drawn.map((node) => node.kind), ['book', 'chapter', 'section', 'section'])
  assert.equal(drawn.filter((node) => node.kind === 'note').length, 0)
})

test('L1 draws exactly the open section\'s notes and nothing from its sibling', () => {
  const drawn = rules.nodesForFold(NODES, { level: 'L1', openSection: 'section:b1:24.1' })
  const notes = drawn.filter((node) => node.kind === 'note').map((node) => node.noteId)
  assert.deepEqual(notes, ['a', 'b'])
  assert.ok(!notes.includes('c'), 'the other section\'s note must stay folded')
  // Structure stays so the book still reads.
  assert.ok(drawn.some((node) => node.kind === 'chapter'))
})

test('L2 draws whatever the Host returned for the query', () => {
  const hits = [{ id: 'note:a', kind: 'note', noteId: 'a', label: '甲', parentId: null }]
  assert.deepEqual(rules.nodesForFold(hits, { level: 'L2' }), hits)
})

test('a section always states its own real count, never an ellipsis', () => {
  assert.equal(rules.sectionFoldLabel({ noteCount: 42 }), '本节 42 张')
  assert.equal(rules.sectionFoldLabel({ noteCount: 0 }), '本节 0 张')
  assert.equal(rules.sectionFoldLabel({}), '本节 0 张')
  assert.doesNotMatch(rules.sectionFoldLabel({ noteCount: 7 }), /…|\.\.\./)
})

test('the tab asks the Host with the live scope (wiring, not just rules)', () => {
  const start = source.indexOf('function GraphTab(props) {')
  assert.ok(start !== -1)
  const next = source.indexOf('\n    function ', start + 10)
  const body = source.slice(start, next === -1 ? source.length : next)
  // The URL is built from the material choice and the search box…
  assert.match(body, /graphRequestUrl\(\{ materialId, query: graphSearch, groupBy, space, roots: scopeRoots \}\)/)
  // …and every scope change refetches (the effect depends on the URL).
  assert.match(body, /\}, \[requestUrl, state\.notesVersion\]\)/)
  // The scope sentence and 「see all」 are rendered straight from the payload.
  assert.match(body, /graphResponse\?\.url === requestUrl && graphResponse\.version === state\.notesVersion/)
  assert.match(body, /const scopeSummary = currentScope/)
  assert.match(body, /scopeSummary\.note/)
  assert.match(body, /payload\.seeAll\.label/)
  // No client-side arithmetic on the Host's numbers.
  assert.doesNotMatch(body, /total\s*-\s*drawn|omitted\s*-|drawn\s*\+/)
})

test('a tag cluster is a bounded box sized by its notes, with a cap', () => {
  const small = rules.clusterRegion([{ x: 10, y: 100 }, { x: 10, y: 130 }], { width: 340 }, 260)
  const big = rules.clusterRegion(
    Array.from({ length: 60 }, (_, index) => ({ x: 10, y: 100 + index * 30 })),
    { width: 340 },
    260,
  )
  assert.ok(small !== null && big !== null)
  // Same width (one column), height follows the count…
  assert.equal(small.width, big.width)
  assert.ok(big.height > small.height)
  // …up to the cap, and a capped box says so (the label still shows the real count).
  assert.equal(big.height, 260 + 22)
  assert.equal(big.capped, true)
  assert.equal(small.capped, false)
  assert.equal(rules.clusterRegion([], { width: 340 }, 260), null)
})

test('zoom picks the detail tier, and a 500-note tag never gets a 10× box', () => {
  assert.equal(rules.zoomTier(0.5), 'L0')
  assert.equal(rules.zoomTier(1), 'L1')
  assert.equal(rules.zoomTier(2), 'L2')
  assert.equal(rules.zoomTier('nonsense'), 'L0')
  const huge = rules.clusterRegion(
    Array.from({ length: 500 }, (_, index) => ({ x: 10, y: index * 30 })),
    { width: 340 },
    260,
  )
  const tiny = rules.clusterRegion([{ x: 10, y: 0 }], { width: 340 }, 260)
  assert.ok(huge.height <= tiny.height * 12, 'the cap keeps the biggest box from dwarfing the smallest')
})

// 2026-11-08 口径变更：默认视图由「分区图」改成「内容关系」。
// 用户原话「知识边给我显示在下面干啥，这都不是图啊」——分区图是嵌套卡片（目录形态），
// 打开图谱应当先给真图。断言强度不变：仍然钉死一个具体默认值。
test('the panel opens on the partition, and the chapter view is gone', () => {
  assert.equal(rules.DEFAULT_GRAPH_VIEW, 'grouping')
  // t73: 章节图 is no longer a view — chapters are a `groupBy=chapter` dimension.
  assert.doesNotMatch(source, /\{ id: 'chapter', label: '章节图' \}/)
  // The opening view must not follow any Host-sent default view (章节图已删).
  assert.doesNotMatch(source, /current \?\? data\.defaultView/)
  // Empty sections are still marked — now inside the partition panel.
  assert.match(source, /data-empty-badge/)
})

test('each view keeps its own unfold and zoom', () => {
  const empty = rules.viewStateOf({}, 'tags')
  assert.deepEqual(empty, { openSection: null, zoom: 1, pan: { x: 0, y: 0 } })

  const both = {
    tags: { openSection: null, zoom: 1, pan: { x: 0, y: 0 } },
    chapter: { openSection: 'section:b1:24.1', zoom: 1.75, pan: { x: 40, y: -12 } },
  }
  // Switching to the chapter view shows *its* unfolded section and *its* scale…
  assert.deepEqual(rules.viewStateOf(both, 'chapter'), {
    openSection: 'section:b1:24.1',
    zoom: 1.75,
    pan: { x: 40, y: -12 },
  })
  // …and the tag view is untouched by that.
  assert.deepEqual(rules.viewStateOf(both, 'tags'), { openSection: null, zoom: 1, pan: { x: 0, y: 0 } })

  // A garbage bucket degrades to the defaults instead of NaN-ing the drawing.
  assert.deepEqual(rules.viewStateOf({ tags: { zoom: 'x', pan: { x: 'y' } } }, 'tags'), {
    openSection: null,
    zoom: 1,
    pan: { x: 0, y: 0 },
  })
})

test('the partition and the tag space travel as ?groupBy= / ?space=', () => {
  assert.equal(rules.graphRequestUrl({ groupBy: 'tag' }), '/study-notes/graph?groupBy=tag')
  assert.equal(
    rules.graphRequestUrl({ groupBy: 'tag', space: 'tag:统计力学' }),
    '/study-notes/graph?groupBy=tag&space=' + encodeURIComponent('tag:统计力学'),
  )
  // They compose with the note scope instead of replacing it.
  assert.match(rules.graphRequestUrl({ query: '勾股', groupBy: 'chapter' }), /\?query=.*&groupBy=chapter/)
})

test('zoom tiers come from the payload, and depth follows them', () => {
  assert.deepEqual(rules.zoomTiersOf(null), [])
  const tiers = [
    { level: 1, label: '第 1 层', showsNotes: false, upToZoom: 0.75 },
    { level: 2, label: '第 2 层', showsNotes: false, upToZoom: 1.4 },
    { level: 3, label: '第 3 层', showsNotes: false, upToZoom: 2.0 },
    { level: 4, label: 'note 点', showsNotes: true, upToZoom: null },
  ]
  const payload = { views: { tags: { regions: { zoom: { tiers } } } } }
  assert.deepEqual(rules.zoomTiersOf(payload), tiers)
  assert.equal(rules.tierForLevel(tiers, 2).upToZoom, 1.4)

  const regions = [
    { id: 'a', level: 1, count: 5 },
    { id: 'b', level: 2, count: 3 },
    { id: 'c', level: 3, count: 1 },
    { id: 'd', level: 4, count: 1 },
  ]
  // Zoom in steps: the first tier the zoom falls under decides the depth…
  assert.deepEqual(rules.visibleRegions(regions, { zoom: 0.5, tiers }).map((r) => r.id), ['a'])
  assert.deepEqual(rules.visibleRegions(regions, { zoom: 1, tiers }).map((r) => r.id), ['a', 'b'])
  assert.deepEqual(rules.visibleRegions(regions, { zoom: 1.5, tiers }).map((r) => r.id), ['a', 'b', 'c'])
  assert.deepEqual(rules.visibleRegions(regions, { zoom: 3, tiers }).map((r) => r.id), ['a', 'b', 'c', 'd'])
  // No tiers in the payload ⇒ no gating: every level is drawn (depth unlimited).
  assert.deepEqual(rules.visibleRegions(regions, { zoom: 1, tiers: [] }).map((r) => r.id), ['a', 'b', 'c', 'd'])
  // A deeper payload draws a deeper picture without touching this code.
  const deep = [{ id: 'x', level: 6, count: 1 }]
  assert.deepEqual(rules.visibleRegions(deep, { zoom: 3, tiers: [] }).map((r) => r.id), ['x'])
})

test('only prerequisite/derivation edges are drawn; related waits for a click', () => {
  const edges = [
    { from: 'a', to: 'b', kind: 'knowledge', relation: 'prerequisite' },
    { from: 'b', to: 'c', kind: 'knowledge', relation: 'derivation' },
    { from: 'c', to: 'd', kind: 'knowledge', relation: 'related' },
    { from: 'd', to: 'e', kind: 'structural', relation: null },
  ]
  assert.deepEqual(rules.edgesForDisplay(edges, {}).map((e) => e.relation), ['prerequisite', 'derivation'])
  assert.deepEqual(rules.edgesForDisplay(edges, { showRelated: true }).map((e) => e.relation), [
    'prerequisite',
    'derivation',
    'related',
  ])
  assert.equal(rules.edgeEvidence({ evidence: '  p.22 手写  ' }), 'p.22 手写')
  assert.equal(rules.edgeEvidence({}), '')
})

test('the panel renders the Host\'s grouping verbatim (wiring)', () => {
  const start = source.indexOf('function RegionPanel(props) {')
  assert.ok(start !== -1)
  const next = source.indexOf('\n    function ', start + 10)
  const panel = source.slice(start, next === -1 ? source.length : next)
  // One sentence from the Host, printed as-is.
  assert.match(panel, /grouping\?\.note/)
  // Regions by level/children — no depth constant anywhere.
  assert.match(panel, /visibleRegions\(regions, \{ zoom, tiers \}\)/)
  assert.match(panel, /region\.parentId === id/)
  assert.doesNotMatch(panel, /MAX_LEVEL|level > 3|level >= 4/)
  // Bare tags never become regions.
  assert.match(panel, /searchOnlyTags/)
  // Ungrouped keeps the Host\'s hint.
  assert.match(panel, /grouping\.ungrouped\.hint/)
  // Multi-tag notes list the Host\'s message and offer a choice.
  assert.match(panel, /multiTagNotes/)
  assert.match(panel, /t\('selectTag', tag\)/)
  // 2026-11-08 功能已删（不是放宽）：用户要求「分区图的知识边删了，这个不需要，
  // 随着后面里面东西越多他越没用」——知识边列表整块从 RegionPanel 移除。
  // 原来钉 edge.anchor.href / 看原文 的正向断言翻成反向，防止它悄悄回来。
  assert.doesNotMatch(panel, /知识边（前置 \/ 推导）/)
  assert.doesNotMatch(panel, /edge\.anchor\.href/)
  assert.doesNotMatch(panel, /看原文/)
  // No arithmetic on the Host\'s numbers inside the panel.
  assert.doesNotMatch(panel, /countOf|reduce\(\(sum|total\s*-\s*|omitted\s*-/)
})

test('a block\'s bar is its share of the biggest block, and an empty one draws nothing', () => {
  assert.equal(rules.regionShare(60, 60), 1)
  assert.equal(rules.regionShare(30, 60), 0.5)
  assert.equal(rules.regionShare(0, 60), 0)
  // A tiny block still gets a visible sliver…
  assert.equal(rules.regionShare(1, 500), 0.04)
  // …and nonsense never produces a broken width.
  assert.equal(rules.regionShare(5, 0), 0)
  assert.equal(rules.regionShare('x', 10), 0)
})

test('a hit says which block it is in, and the deepest block wins', () => {
  const regions = [
    { id: 'a', label: '统计力学', level: 1, notes: ['n1', 'n2'] },
    { id: 'b', label: '统计力学/系综', level: 2, notes: ['n1'] },
  ]
  assert.equal(rules.regionOfNote(regions, 'n1').id, 'b', 'the deepest region should win')
  assert.equal(rules.regionOfNote(regions, 'n2').id, 'a')
  assert.equal(rules.regionOfNote(regions, 'n3'), null)
})

test('an empty result says whether it missed or was truncated', () => {
  assert.equal(rules.emptyResultMessage({ hits: 3 }, '勾股'), '')
  assert.match(rules.emptyResultMessage({ hits: 0, hitsOmitted: 0 }, '勾股'), /没命中任何一张/)
  assert.match(rules.emptyResultMessage({ hits: 0, hitsOmitted: 7 }, '勾股'), /有 7 张命中但被截断了/)
})

test('the panel really offers the four interactions (wiring)', () => {
  const start = source.indexOf('function RegionPanel(props) {')
  const next = source.indexOf('\n    function ', start + 10)
  const panel = source.slice(start, next === -1 ? source.length : next)
  // 能扫: bars + an explicit empty mark.
  assert.match(panel, /regionShare\(region\.count, maxCount\)/)
  assert.match(panel, /'data-empty': String\(Number\(region\.count\) === 0\)/)
  assert.match(panel, /data-empty-badge/)
  // 找得到: the hit list places every hit in its block, and explains an empty one.
  assert.match(panel, /emptyResultMessage/)
  assert.match(panel, /filter\(\(note\) => note\.isHit === true\)/)
  assert.match(panel, /regionByNote\.get\(entry\.id\)\.label/)
  // 跳得走: a block opens its next level, a note opens its body.
  assert.match(panel, /props\.onFocusRegion\(region\.id\)/)
  assert.match(panel, /props\.onOpenNote\(noteId\)/)
  // 不糊: no statistics on an edge line — evidence text and the anchor only.
  const edgeBlock = panel.slice(panel.indexOf('知识边（前置 / 推导）'))
  assert.doesNotMatch(edgeBlock, /条（|count|\b\d+ 次\b/)
})

test('the panel cannot hide a note the Host can find (t69 wiring)', () => {
  const start = source.indexOf('function NotesTab(props) {')
  assert.ok(start !== -1)
  const next = source.indexOf('\n    function ', start + 10)
  const tab = source.slice(start, next === -1 ? source.length : next)
  // The query goes to the Host…
  assert.match(tab, /searchNotesUrl\(\{ query: searchText, limit: 100 \}\)/)
  // …and the numbers on screen are the Host's (`note/total/returned/truncated`).
  assert.match(tab, /server: page,/)
  assert.match(source, /props\.server\?\.note/)
  assert.match(tab, /truncated: page\?\.truncated === true/)
  // No local copy of the library is consulted for matching any more.
  assert.doesNotMatch(tab, /filterRecords\(/)
  assert.doesNotMatch(tab, /NOTE_INDEX_LIMIT/)
})


test('graph dimension buttons read from the Host, never from a client-side map (t102 → t104)', () => {
  // t104 起：按钮文案**按数据走**——Host 在 `dimensionLabels` 里给每个维度的根层名字，
  // 前端只渲染它。旧口径（t102）是 client 里一张写死的四个词的映射表，已删；
  // 这条断言随之反转：映射表必须不存在，文案必须来自 payload。
  // 唯一的维度映射表现在只剩**前缀**（t105）：知识点/资料/章节/顺序。
  // 旧口径 t102/t104 禁的是「维度 → 内容词」（按知识点/按资料文件…），那类必须不存在。
  const maps = [...source.matchAll(/\{ tag: '([^']+)', material: '([^']+)', chapter: '([^']+)', order: '([^']+)' \}/g)]
  assert.equal(maps.length, 1, 'client 里只应剩一张维度表（前缀表）')
  assert.deepEqual(maps[0].slice(1), ['知识点', '资料', '章节', '顺序'], '这张表只能是前缀')
  for (const legacy of ['按知识点', '按资料文件', '按章节', '按顺序位']) {
    assert.equal(source.includes(legacy), false, `旧的内容词不许回来：${legacy}`)
  }
  assert.ok(source.includes('dimensionLabels'), '按钮文案必须来自 Host 的 dimensionLabels')
  // t105：拼接函数里按维度取 Host 的 text（`labels?.[entry]?.text`），前缀由 DIMENSION_PREFIX 给。
  assert.match(source, /labels\?\.\[entry\]\?\.text/, '按维度取 Host 给的 text')

  // 用户 2026-11-08 明确不要那句引导语：分组里显示的就是知识点，一眼就知道。
  // 这条是**反向**断言，取代原来钉住引导句的断言（功能已删，不是放宽）。
  assert.doesNotMatch(source, /data-groupby-hint/)
  assert.doesNotMatch(source, /换个切法/)

  // No internal field name is shown to the user on that row.
  const row = source.slice(source.indexOf("'data-dimension'"), source.indexOf("'｜ 分组空间'"))
  for (const word of ['tag 空间', 'groupBy:', 'materialId']) {
    assert.ok(!row.includes(word), `the dimension row must not show ${word}`)
  }
})
