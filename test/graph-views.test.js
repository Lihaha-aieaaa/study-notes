/**
 * t8's contract: three graph views, chapter graph first.
 *
 * What is pinned here (each item is an acceptance line):
 * - the outline parser finds chapters/sections and ignores the 目录 ghosts;
 * - the chapter view hangs notes under the section their page falls in;
 * - sections with no notes exist as nodes (`empty: true`) — the gap view;
 * - every view's groups **partition** its nodes, and a chip's `count` equals the
 *   set that clicking it focuses (`focusNodes`) — checked for every group;
 * - layout is deterministic (same view → same coordinates) and never random;
 * - the relation view colours edges by origin and groups by component;
 * - `/study-notes/graph` returns `defaultGroupBy: 'tag'` (章节是维度，不是独立视图)。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import test from 'node:test'

import { openDatabase } from '../src/db.js'
import { createGraphHandler, graphPayload } from '../src/graph-route.js'
import { buildGraphViews, chapterView, focusNodes, relationsView, tagView } from '../src/graph-views.js'
import { buildOutline, isTocPage, locatePage } from '../src/outline.js'
import { layoutView } from '../src/graph-layout.js'
import { insertNote } from '../src/db.js'
import { cachePath, CACHE_VERSION, writeCache } from '../src/ingest/index.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { createNote } from '../src/notes.js'
import { ensureLayout, layout } from '../src/paths.js'

/** A book with front matter, two chapters, a gap section and a TOC page. */
const PAGES = [
  {
    index: 1,
    text: '义务教育教科书 数学 八年级下册\n定价：7.75元',
  },
  {
    index: 2,
    text: '目\n录[图]\n第二十四章\n勾股定理\n24.1\n勾股定理\n2\n阅读与思考\n3\n24.2\n勾股定理的逆定理\n4\n第二十五章\n平行四边形\n24',
  },
  {
    index: 3,
    text: '第二十四章\n勾股定理\n章前图中的图案是 2002 年国际数学家大会的会徽。',
  },
  { index: 4, text: '!"#$%&\'()*\n24.1\n勾股定理\n直角三角形两直角边的平方和等于斜边的平方。' },
  { index: 5, text: '!"#$%&\'()*\n勾股定理有广泛应用，下面我们用它解决几个问题。' },
  { index: 6, text: '!"#$%&\'()*\n24.2\n勾股定理的逆定理\n据说古埃及人用下图的方法画直角。' },
  { index: 7, text: '!"#$%&\'()*\n像 15，8，17 这样，能够成为直角三角形三条边长的三个正整数。' },
  { index: 8, text: '第二十五章\n平行四边形\n与三角形一样，平行四边形也是一种基本图形。' },
  { index: 9, text: '!"#$%&\'()*\n25.1\n平行四边形的性质\n两组对边分别平行的四边形叫做平行四边形。' },
  { index: 10, text: '!"#$%&\'()*\n25.2\n平行四边形的判定\n根据定义，可以判定一个四边形是不是平行四边形。' },
]

function noteRow(overrides = {}) {
  return {
    id: 'n-1',
    title: '勾股定理',
    tags: ['数学'],
    rev: 1,
    origin: 'model',
    images: [],
    createdAt: '2026-11-02T08:00:00.000Z',
    source: { page: 4, materialId: 'book-1', path: '/tmp/book.pdf' },
    ...overrides,
  }
}

function materialRow(overrides = {}) {
  return { id: 'book-1', title: '数学八年级下册', subject: '数学', status: 'parsed', page_count: 10, ...overrides }
}

function buildFixture(notes = []) {
  const outline = buildOutline(PAGES, { materialId: 'book-1', title: '数学八年级下册' })
  return {
    outline,
    views: buildGraphViews({
      notes,
      materials: [materialRow()],
      outlines: new Map([['book-1', outline]]),
      edges: [],
    }),
  }
}

/* ── outline ─────────────────────────────────────────────────────────── */

test('the outline finds chapters and sections and skips the 目录 page', () => {
  const outline = buildOutline(PAGES, { materialId: 'book-1', title: '数学八年级下册' })
  assert.deepEqual(outline.tocPages, [2], 'the 目录 page must be recognized and skipped')
  assert.deepEqual(
    outline.chapters.map((chapter) => [chapter.number, chapter.title, chapter.page, chapter.pageEnd]),
    [
      ['二十四', '勾股定理', 3, 7],
      ['二十五', '平行四边形', 8, 10],
    ],
  )
  assert.deepEqual(
    outline.chapters[0].sections.map((section) => [section.number, section.title, section.page, section.pageEnd]),
    [
      ['24.1', '勾股定理', 4, 5],
      ['24.2', '勾股定理的逆定理', 6, 7],
    ],
  )
  // A page lands in exactly one section.
  assert.equal(locatePage(outline, 4).section.number, '24.1')
  assert.equal(locatePage(outline, 5).section.number, '24.1')
  assert.equal(locatePage(outline, 6).section.number, '24.2')
  assert.equal(locatePage(outline, 3).chapter.number, '二十四')
  assert.equal(locatePage(outline, 3).section, null)
  assert.equal(locatePage(outline, 99).chapter, null)
  assert.equal(isTocPage('目\n录\n第二十四章'), true)
  assert.equal(isTocPage('24.1\n勾股定理\n直角三角形两直角边的平方和等于斜边的平方。'), false)
})

/* ── chapter view ────────────────────────────────────────────────────── */

test('the chapter view hangs notes under their section and keeps empty sections visible', () => {
  const notes = [
    noteRow({ id: 'n-1', title: '勾股定理', source: { page: 4, materialId: 'book-1' } }),
    noteRow({ id: 'n-2', title: '勾股定理的逆定理', source: { page: 6, materialId: 'book-1' } }),
    noteRow({ id: 'n-3', title: '章前的话', source: { page: 3, materialId: 'book-1' } }),
  ]
  const { views } = buildFixture(notes)
  const view = views.chapter
  assert.equal(view.kind, 'chapter')

  const byId = new Map(view.nodes.map((node) => [node.id, node]))
  const section41 = byId.get('section:book-1:24.1')
  const section42 = byId.get('section:book-1:24.2')
  const section251 = byId.get('section:book-1:25.1')
  const section252 = byId.get('section:book-1:25.2')
  assert.equal(section41.noteCount, 1)
  assert.equal(section41.empty, false)
  assert.equal(section42.noteCount, 1)
  // 第二十五章 has no notes at all: both of its sections must still be nodes.
  assert.equal(section251.empty, true)
  assert.equal(section252.empty, true)
  assert.equal(section251.noteCount, 0)

  // The note on page 4 hangs under 24.1; the page-3 note sits in the chapter's
  // 未分节 bucket, not lost and not invented into a section.
  const heldBy41 = view.edges.filter((edge) => edge.from === 'section:book-1:24.1').map((edge) => edge.to)
  assert.deepEqual(heldBy41, ['note:n-1'])
  assert.ok(view.nodes.some((node) => node.bucket === true && node.label === '未分节'))

  assert.deepEqual(view.stats, {
    books: 1,
    chapters: 2,
    sections: 4,
    emptySections: 2,
    sectionsWithNotes: 2,
    notes: 3,
    emptySectionLabels: ['25.1 平行四边形的性质', '25.2 平行四边形的判定'],
  })
})

test('a book whose notes predate the outline holds them directly', () => {
  const notes = [noteRow({ id: 'n-9', source: { page: 4, materialId: 'book-2' } })]
  const views = buildGraphViews({
    notes,
    materials: [materialRow({ id: 'book-2', title: '没有章节的资料' })],
    outlines: new Map(),
    edges: [],
  })
  const book = views.chapter.nodes.find((node) => node.kind === 'book')
  assert.equal(views.chapter.nodes.find((node) => node.kind === 'note').parentId, book.id)
  assert.equal(views.chapter.groups[0].noteCount, 1)
})

test('opening the chapter dimension reads existing cache and never parses on a cache miss', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-chapter-cache-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  try {
    const source = path.join(dir, 'book.md')
    fs.writeFileSync(source, '# Book\n\nFirst page.\n')
    const book = registerMaterial(db, source)
    db.prepare("UPDATE materials SET status = 'parsed', parsed_sha256 = sha256 WHERE id = ?").run(book.id)
    insertNote(db, { id: 'a', title: 'a', sourcePage: 4, sourceMaterialId: book.id, tags: ['week3'] })

    const request = { groupBy: 'chapter' }
    const fallback = graphPayload(db, paths, request).grouping
    assert.ok(fallback.regions.some((region) => region.level === 2 && region.label === 'week3'))
    assert.equal(fs.existsSync(cachePath(paths.cacheDir, book.id)), false)

    writeCache(paths.cacheDir, book.id, { cacheVersion: CACHE_VERSION, sha256: book.sha256, pages: PAGES })
    const cached = graphPayload(db, paths, request).grouping
    assert.ok(cached.regions.some((region) => region.level === 3))
    assert.ok(!cached.regions.some((region) => region.label === 'week3'))
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/* ── the chip invariant, for every view and every group ──────────────── */

function assertGroupsPartition(view, label) {
  const nodeIds = view.nodes.map((node) => node.id)
  const claimed = new Map()
  for (const group of view.groups) {
    assert.equal(group.count, group.memberNodeIds.length, `${label}: ${group.id} count must equal its member list`)
    const focused = focusNodes(view, group.id)
    assert.deepEqual(
      [...focused.nodeIds].sort(),
      [...group.memberNodeIds].sort(),
      `${label}: chip ${group.id} must focus exactly its members`,
    )
    assert.equal(
      focused.noteIds.length,
      group.memberNodeIds.filter((id) => id.startsWith('note:')).length,
      `${label}: ${group.id} note count`,
    )
    for (const nodeId of group.memberNodeIds) {
      assert.ok(nodeIds.includes(nodeId), `${label}: ${group.id} claims an unknown node ${nodeId}`)
      assert.ok(!claimed.has(nodeId), `${label}: node ${nodeId} belongs to two groups (${claimed.get(nodeId)} and ${group.id})`)
      claimed.set(nodeId, group.id)
    }
  }
  assert.equal(claimed.size, nodeIds.length, `${label}: every node must belong to exactly one group`)
  const union = view.groups.flatMap((group) => group.memberNodeIds).sort()
  assert.deepEqual(union, [...nodeIds].sort(), `${label}: groups must cover every node exactly once`)
}

test('chip counts equal the focused set in every view (逐组核对)', () => {
  const notes = [
    noteRow({ id: 'n-1', source: { page: 4, materialId: 'book-1' }, tags: ['数学', '勾股'] }),
    noteRow({ id: 'n-2', source: { page: 6, materialId: 'book-1' }, tags: ['数学'] }),
    noteRow({ id: 'n-3', source: { page: 9, materialId: 'book-1' }, tags: ['几何'] }),
    noteRow({ id: 'n-4', source: { page: null, materialId: null }, tags: ['几何'], createdAt: '2026-10-01T00:00:00.000Z' }),
  ]
  const edges = [
    { from: 'n-1', to: 'n-2', basis: 'tag:数学', origin: 'tag' },
    { from: 'n-2', to: 'n-3', basis: 'model:same-idea', origin: 'model' },
  ]
  const outline = buildOutline(PAGES, { materialId: 'book-1', title: '数学八年级下册' })
  const views = buildGraphViews({
    notes,
    materials: [materialRow()],
    outlines: new Map([['book-1', outline]]),
    edges,
  })

  assertGroupsPartition(views.chapter, 'chapter')
  assertGroupsPartition(views.relations, 'relations')
  for (const dimension of ['subject', 'week', 'tag']) {
    assertGroupsPartition(views.tags.byDimension[dimension], `tags/${dimension}`)
  }
  // Every chip count is a real, non-empty set.
  for (const view of [views.chapter, views.relations]) {
    for (const group of view.groups) assert.ok(group.count > 0)
  }
  // 4 notes, 3 of them in book-1, 1 loose: the chapter view still covers all.
  assert.equal(views.chapter.stats.notes, 4)
  assert.equal(focusNodes(views.chapter, null).noteIds.length, 4)
})

test('focusing a chapter node focuses that chapter and everything below it', () => {
  const notes = [noteRow({ id: 'n-1', source: { page: 4, materialId: 'book-1' } })]
  const { views } = buildFixture(notes)
  const focused = focusNodes(views.chapter, 'chapter:book-1:二十四')
  const kinds = focused.nodeIds.map((id) => id.split(':')[0])
  assert.ok(kinds.includes('chapter'))
  assert.ok(kinds.includes('section'))
  assert.ok(kinds.includes('note'))
  assert.deepEqual(focused.noteIds, ['n-1'])
  // Focusing something unknown yields nothing rather than everything.
  assert.deepEqual(focusNodes(views.chapter, 'nope'), { nodeIds: [], noteIds: [] })
})

/* ── determinism ─────────────────────────────────────────────────────── */

test('the same graph produces byte-identical coordinates, with no randomness', () => {
  const notes = [
    noteRow({ id: 'n-1', source: { page: 4, materialId: 'book-1' } }),
    noteRow({ id: 'n-2', source: { page: 9, materialId: 'book-1' } }),
  ]
  const first = buildFixture(notes).views
  const second = buildFixture(notes).views
  assert.deepEqual(JSON.parse(JSON.stringify(first)), JSON.parse(JSON.stringify(second)))
  assert.deepEqual(layoutView(first.chapter), layoutView(second.chapter))
  assert.deepEqual(layoutView(first.relations), layoutView(second.relations))

  const source = fs.readFileSync(new URL('../src/graph-layout.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /Math\.random|Date\.now/, 'the layout must not depend on randomness or the clock')
  const viewsSource = fs.readFileSync(new URL('../src/graph-views.js', import.meta.url), 'utf8')
  assert.doesNotMatch(viewsSource, /Math\.random/, 'the view model must be deterministic')
})

test('every node gets a position and the layout is a pure function of the view', () => {
  const notes = [noteRow({ id: 'n-1', source: { page: 4, materialId: 'book-1' } })]
  const { views } = buildFixture(notes)
  for (const view of [views.chapter, views.relations, views.tags.byDimension.subject]) {
    assert.deepEqual(Object.keys(view.layout.positions).sort(), view.nodes.map((node) => node.id).sort())
    assert.ok(view.layout.width > 0 && view.layout.height > 0)
    assert.deepEqual(layoutView(view), view.layout)
  }
})

/* ── tags & relations ────────────────────────────────────────────────── */

test('the tag view groups by subject, week and tag, and each note is in one group', () => {
  const notes = [
    noteRow({ id: 'n-1', tags: ['数学', '勾股'], createdAt: '2026-11-02T08:00:00.000Z' }),
    noteRow({ id: 'n-2', tags: ['几何'], createdAt: '2026-11-03T08:00:00.000Z' }),
  ]
  const view = tagView({ notes, materials: [materialRow({ subject: '数学' })] })
  assert.deepEqual(view.dimensions.map((entry) => entry.id), ['subject', 'week', 'tag'])
  assert.equal(view.defaultDimension, 'subject')
  const subject = view.byDimension.subject
  const groupLabels = subject.groups.map((group) => group.label)
  assert.deepEqual(groupLabels, ['数学'])
  assert.equal(subject.groups[0].noteCount, 2)

  const week = view.byDimension.week
  // 2026-11-02 is ISO week 45; the two notes share it.
  assert.equal(week.groups.length, 1)
  assert.match(week.groups[0].label, /第 45 周/)

  const tag = view.byDimension.tag
  assert.deepEqual(tag.groups.map((group) => group.label).sort(), ['几何', '数学'])
  // Each note appears exactly once per dimension.
  for (const dimension of ['subject', 'week', 'tag']) {
    const noteIds = view.byDimension[dimension].groups.flatMap((group) =>
      group.memberNodeIds.filter((id) => id.startsWith('note:')),
    )
    assert.equal(new Set(noteIds).size, notes.length)
  }
})

test('the relation view colours edges by origin and groups notes into components', () => {
  const notes = [noteRow({ id: 'n-1' }), noteRow({ id: 'n-2' }), noteRow({ id: 'n-3' })]
  const view = relationsView({
    notes,
    edges: [
      { from: 'n-1', to: 'n-2', basis: 'model:same-idea', origin: 'model' },
      { from: 'n-2', to: 'n-1', basis: 'tag:数学', origin: 'tag' },
    ],
  })
  assert.equal(view.kind, 'relations')
  assert.deepEqual(view.edges.map((edge) => [edge.origin, edge.kind]), [
    ['model', 'relation'],
    ['tag', 'relation'],
  ])
  assert.deepEqual(view.legend.map((entry) => entry.origin), ['model', 'tag', 'user'])
  // n-1 and n-2 are one component; n-3 is alone.
  assert.equal(view.groups.length, 2)
  const sizes = view.groups.map((group) => group.count).sort()
  assert.deepEqual(sizes, [1, 2])
  assert.ok(view.groups.some((group) => group.isolated === true))
  // Edges are remapped to node ids, not raw note ids.
  assert.deepEqual(view.edges[0], {
    from: 'note:n-1',
    to: 'note:n-2',
    kind: 'relation',
    origin: 'model',
    basis: 'model:same-idea',
  })
})

/* ── the route ───────────────────────────────────────────────────────── */

function exchange(url) {
  const req = { method: 'GET', url, headers: {}, async *[Symbol.asyncIterator]() {} }
  const chunks = []
  const res = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk))
      callback()
    },
  })
  res.statusCode = 0
  res.headers = {}
  res.headersSent = false
  res.writeHead = function writeHead(code, headerMap) {
    this.statusCode = code
    this.headers = headerMap ?? {}
    this.headersSent = true
    return this
  }
  return { req, res, body: () => Buffer.concat(chunks).toString('utf8') }
}

test('the graph route answers with the chapter view first and all three views', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-graph-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  try {
    const bookPath = path.join(dir, 'book.pdf')
    fs.writeFileSync(bookPath, '%PDF-1.4\n%%EOF\n')
    const material = registerMaterial(db, bookPath, { now: '2026-11-08T00:00:00.000Z' })
    // No parse (the file does not exist): the chapter view must still answer,
    // with the notes under the book rather than failing the request.
    db.prepare("UPDATE materials SET status = 'registered', page_count = 10 WHERE id = ?").run(material.id)
    insertNote(db, {
      id: 'n-graph-1',
      title: '图里的一张 note',
      body: '正文',
      sourcePage: 4,
      sourceMaterialId: material.id,
      tags: ['数学'],
      now: '2026-11-08T00:00:00.000Z',
    })
    const payload = graphPayload(db, paths)
    assert.equal(payload.defaultGroupBy, 'tag')
    assert.deepEqual(Object.keys(payload.views), ['chapter', 'tags', 'relations'])
    assert.equal(payload.views.chapter.kind, 'chapter')
    assert.ok(payload.views.chapter.nodes.some((node) => node.kind === 'note' && node.noteId === 'n-graph-1'))
    assert.ok(payload.views.chapter.layout.positions['note:n-graph-1'] !== undefined)
    // Legacy flat shape stays for callers that only need note nodes/edges.
    assert.equal(payload.nodes.length, 1)
    assert.deepEqual(payload.edges, [])

    const handler = createGraphHandler({ db, paths })
    const { req, res, body } = exchange('/study-notes/graph')
    await handler(req, res)
    assert.equal(res.statusCode, 200)
    assert.equal(JSON.parse(body()).defaultGroupBy, 'tag')
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the chapter view of a real book has real chapters, sections and page ranges', async (t) => {
  const pdf = path.resolve(
    import.meta.dirname,
    '..',
    '..',
    '..',
    'ChinaTextbook/初中（五•四学制）/数学/人教版-人民教育出版社/八年级/义务教育教科书（五•四学制）·数学八年级下册.pdf',
  )
  if (!fs.existsSync(pdf)) {
    t.skip('本机没有 ChinaTextbook/，跳过真教材的大纲解析')
    return
  }
  const { ingestMaterial } = await import('../src/ingest/index.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-outline-real-'))
  try {
    const parsed = ingestMaterial({
      filePath: pdf,
      paths: { assetsDir: path.join(dir, 'assets'), cacheDir: path.join(dir, 'cache') },
    })
    const outline = buildOutline(parsed.pages, { materialId: 'real', title: parsed.title })
    assert.ok(outline.chapters.length >= 2, `expected real chapters, got ${outline.chapters.length}`)
    const sectionCount = outline.chapters.reduce((sum, chapter) => sum + chapter.sections.length, 0)
    assert.ok(sectionCount >= 4, `expected real sections, got ${sectionCount}`)
    // No section before its chapter, no negative ranges.
    for (const chapter of outline.chapters) {
      assert.ok(chapter.page >= 2, `chapter ${chapter.number} starts on page ${chapter.page}`)
      assert.ok(chapter.pageEnd >= chapter.page)
      let previous = chapter.page - 1
      for (const section of chapter.sections) {
        assert.ok(section.page >= chapter.page, `section ${section.number} starts before its chapter`)
        assert.ok(section.page >= previous, 'sections must be in page order')
        assert.ok(section.pageEnd >= section.page)
        previous = section.page
      }
    }
    // The 目录 pages must not become chapters: no chapter may start on the
    // first few pages of the book.
    assert.ok(outline.tocPages.length >= 1, 'the 目录 page should be recognized')
    // And every page in the book is inside exactly zero or one chapter.
    for (let page = 1; page <= parsed.pageCount; page += 1) {
      const hits = outline.chapters.filter((chapter) => page >= chapter.page && page <= chapter.pageEnd)
      assert.ok(hits.length <= 1, `page ${page} matched ${hits.length} chapters`)
    }
    console.log(
      `real outline: ${outline.chapters.length} chapters, ${sectionCount} sections, toc pages ${outline.tocPages.join(',')}`,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
