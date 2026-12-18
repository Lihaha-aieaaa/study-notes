/**
 * Reading order: the user's 2026-11-08 decision that "顺序靠标签，不靠解析文档结构".
 *
 * The three cases the task names explicitly, plus the guards that keep the
 * feature honest:
 *
 *  1. positions are picked up from the file name/path — `week3`, `Lecture 5`,
 *     `第3讲`, `2024-10-07` — and a name that states nothing stays empty
 *     (no guessing, no chapter parsing);
 *  2. notes sort by (material order → page → paragraph start), all three taken
 *     from the anchor the selection already recorded;
 *  3. materials without a position sort **last** and are flagged `未定位`.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SCHEMA_VERSION, openDatabase } from '../src/db.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { createNote } from '../src/notes.js'
import {
  ORDER_KIND,
  UNPOSITIONED,
  compareMaterials,
  ensureMaterialOrder,
  inferOrderFromPath,
  listMaterialsInOrder,
  materialOrderView,
  notesInReadingOrder,
  parseChineseNumber,
  parseOrderValue,
  setMaterialOrder,
  sortMaterials,
  swapMaterialOrder,
} from '../src/order.js'

/** Temp directory + open database, awaited so async bodies finish first. */
async function withDb(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-order-'))
  const db = openDatabase(':memory:')
  try {
    return await body({ dir, db })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Register a material at a path shaped like a real course tree. */
function material(db, dir, relativePath) {
  const file = path.join(dir, relativePath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'placeholder-bytes')
  return registerMaterial(db, file)
}

test('a position is picked up from the file name — week / lecture / 第N讲 / date', () => {
  // The four spellings the task names, each in a realistic file name.
  const cases = [
    ['week3/lecture-notes.pdf', 'week3', ORDER_KIND.INDEX, 3],
    ['物理/Lecture 5 - 电磁感应.pdf', 'lecture 5', ORDER_KIND.INDEX, 5],
    ['数学/第3讲 函数与图像.pdf', '第3讲', ORDER_KIND.INDEX, 3],
    ['课件/2024-10-07 天体物理.pdf', '2024-10-07', ORDER_KIND.DATE, 20003],
  ]
  for (const [relative, label, kind, key] of cases) {
    const inferred = inferOrderFromPath(path.join('/books', relative))
    assert.ok(inferred !== null, `no position inferred from ${relative}`)
    assert.equal(inferred.label, label, relative)
    assert.equal(inferred.kind, kind, relative)
    assert.equal(inferred.key, key, relative)
  }
})

test('the file name wins over directories, and nearest directory wins over far ones', () => {
  const byName = inferOrderFromPath('/books/week2/slides/第5讲 复习.pdf')
  assert.equal(byName.where, 'file')
  assert.equal(byName.key, 5)

  const byNearestDir = inferOrderFromPath('/books/week2/lecture3/handout.pdf')
  assert.equal(byNearestDir.where, 'directory')
  assert.equal(byNearestDir.segment, 'lecture3')
  assert.equal(byNearestDir.key, 3)
})

test('a name that states no position stays empty — no guessing, no chapter parsing', () => {
  for (const name of [
    'scan_0012.pdf',
    '期末复习.pdf',
    'chapter3.pdf',
    '第3章 静电场.pdf',
    '第3节 电阻.pdf',
    '第3单元 测试.pdf',
    'weekend.pdf',
  ]) {
    assert.equal(inferOrderFromPath(`/books/${name}`), null, `must not infer from ${name}`)
  }
  // Same rule for what the user types: unknown text is refused, not coerced.
  assert.equal(parseOrderValue('这周的讲义'), null)
  assert.equal(parseOrderValue('第3章'), null)
})

test('Chinese numerals parse and the tool accepts what a person would type', () => {
  assert.equal(parseChineseNumber('三'), 3)
  assert.equal(parseChineseNumber('十'), 10)
  assert.equal(parseChineseNumber('十二'), 12)
  assert.equal(parseChineseNumber('二十三'), 23)
  assert.equal(parseChineseNumber('一百'), 100)
  assert.equal(parseChineseNumber('abc'), null)

  assert.deepEqual(parseOrderValue('第三周'), { key: 3, label: '第三周', kind: ORDER_KIND.INDEX })
  assert.deepEqual(parseOrderValue('week3'), { key: 3, label: 'week3', kind: ORDER_KIND.INDEX })
  assert.deepEqual(parseOrderValue('Lecture 5'), { key: 5, label: 'lecture 5', kind: ORDER_KIND.INDEX })
  assert.deepEqual(parseOrderValue('2024-10-07'), { key: 20003, label: '2024-10-07', kind: ORDER_KIND.DATE })
  // Eight digits starting with 20 are a date, not an ordinal.
  assert.equal(parseOrderValue('20241007').kind, ORDER_KIND.DATE)
  // A bare number is the user's own scale.
  assert.deepEqual(parseOrderValue(7), { key: 7, label: '7', kind: ORDER_KIND.MANUAL })
  assert.deepEqual(parseOrderValue('7'), { key: 7, label: '7', kind: ORDER_KIND.MANUAL })
  assert.equal(parseOrderValue(''), null)
  assert.equal(parseOrderValue('   '), null)
})

test('reading a material gives it its position, and a user position is never overwritten', async () => {
  await withDb(async ({ dir, db }) => {
    const week3 = material(db, dir, 'week3/讲义.pdf')
    const unpositioned = material(db, dir, 'scan_0012.pdf')

    const inferred = ensureMaterialOrder(db, week3.id)
    assert.equal(Number(inferred.order_key), 3)
    assert.equal(inferred.order_label, 'week3')
    assert.equal(inferred.order_kind, ORDER_KIND.INDEX)
    assert.equal(inferred.order_source, 'path')

    const empty = ensureMaterialOrder(db, unpositioned.id)
    assert.equal(empty.order_key, null)
    assert.equal(materialOrderView(empty).missing, true)
    assert.equal(materialOrderView(empty).label, UNPOSITIONED)

    // The user says "this one is 第三周" — the path must not win afterwards.
    setMaterialOrder(db, unpositioned.id, parseOrderValue('第三周'))
    const afterRead = ensureMaterialOrder(db, unpositioned.id)
    assert.equal(Number(afterRead.order_key), 3)
    assert.equal(afterRead.order_label, '第三周')
    assert.equal(afterRead.order_source, 'user')
  })
})

test('materials sort by position, and unpositioned ones go last, flagged', async () => {
  await withDb(async ({ dir, db }) => {
    const week2 = material(db, dir, 'week2/a.pdf')
    const week1 = material(db, dir, 'week1/b.pdf')
    const loose = material(db, dir, 'misc/scan_0012.pdf')
    const dated = material(db, dir, '2024-10-07/讲义.pdf')

    const ordered = listMaterialsInOrder(db)
    assert.deepEqual(
      ordered.map((row) => row.id),
      [week1.id, week2.id, dated.id, loose.id],
    )
    assert.deepEqual(ordered.map((row) => row.position), [1, 2, 3, 4])
    assert.deepEqual(ordered.map((row) => row.order.missing), [false, false, false, true])
    assert.equal(ordered[3].order.label, UNPOSITIONED)
    // The database really holds the inferred positions (not just the view).
    assert.equal(Number(db.prepare('SELECT order_key FROM materials WHERE id = ?').get(week1.id).order_key), 1)
  })
})

test('notes sort by material order → page → paragraph start, from the recorded anchor', async () => {
  await withDb(async ({ dir, db }) => {
    const laterMaterial = material(db, dir, 'week2/book.pdf')
    const earlierMaterial = material(db, dir, 'week1/book.pdf')
    const looseMaterial = material(db, dir, 'misc/scan.pdf')

    /** One note anchored to a material, page and paragraph range. */
    const anchor = (title, row, page, paraStart) => createNote(db, {
      title,
      body: `正文：${title}`,
      source: { materialId: row.id, path: row.path, page, pageEnd: page, paraStart, paraEnd: paraStart },
    })

    // Created out of order on purpose: the sort must not depend on insert order.
    // Names encode (material, page, paragraph) so the expected list is readable.
    anchor('B-P2-para1', laterMaterial, 2, 1)
    anchor('X-P1-para1', looseMaterial, 1, 1)
    anchor('A-P2-para2', earlierMaterial, 2, 2)
    anchor('B-P1-para3', laterMaterial, 1, 3)
    anchor('A-P1-para5', earlierMaterial, 1, 5)
    anchor('A-P2-para1', earlierMaterial, 2, 1)
    anchor('B-P1-para1', laterMaterial, 1, 1)

    const ordered = notesInReadingOrder(db)
    assert.deepEqual(ordered.map((note) => note.title), [
      // material order 1 (week1) first, then page, then paragraph start
      'A-P1-para5',
      'A-P2-para1',
      'A-P2-para2',
      // material order 2 (week2), same two keys again
      'B-P1-para1',
      'B-P1-para3',
      'B-P2-para1',
      // no position → last, flagged
      'X-P1-para1',
    ])
    assert.deepEqual(ordered.map((note) => note.order.position), [1, 2, 3, 4, 5, 6, 7])
    assert.deepEqual(ordered.map((note) => note.order.positioned), [true, true, true, true, true, true, false])
    // Positions come from the anchor the note already carried.
    assert.equal(ordered[0].source.page, 1)
    assert.equal(ordered[1].source.paraStart, 1)
    assert.equal(ordered[2].source.paraStart, 2)

    // Filtering by material keeps the same within-material order.
    const onlyLater = notesInReadingOrder(db, { materialId: laterMaterial.id })
    assert.deepEqual(onlyLater.map((note) => note.title), ['B-P1-para1', 'B-P1-para3', 'B-P2-para1'])
  })
})

test('swapping two positions moves the whole slot, provenance included', async () => {
  await withDb(async ({ dir, db }) => {
    const first = material(db, dir, 'week1/a.pdf')
    const second = material(db, dir, 'week2/b.pdf')
    ensureMaterialOrder(db, first.id)
    ensureMaterialOrder(db, second.id)

    const { left, right } = swapMaterialOrder(db, first.id, second.id)
    assert.equal(Number(left.order_key), 2)
    assert.equal(Number(right.order_key), 1)

    // Swapping with a user-set position carries that provenance across.
    setMaterialOrder(db, first.id, parseOrderValue('第五周'))
    swapMaterialOrder(db, first.id, second.id)
    const moved = db.prepare('SELECT * FROM materials WHERE id = ?').get(second.id)
    assert.equal(moved.order_label, '第五周')
    assert.equal(moved.order_source, 'user')
  })
})

test('the comparator is deterministic and unpositioned rows never jump ahead', () => {
  const rows = [
    { id: 'c', title: 'C', order_key: null },
    { id: 'b', title: 'B', order_key: 2 },
    { id: 'a', title: 'A', order_key: 1 },
    { id: 'd', title: 'D', order_key: null },
  ]
  assert.deepEqual(sortMaterials(rows).map((row) => row.id), ['a', 'b', 'c', 'd'])
  assert.ok(compareMaterials({ order_key: null }, { order_key: 1 }) > 0)
  assert.ok(compareMaterials({ order_key: 1 }, { order_key: null }) < 0)
})

test('a v4 database upgrades in place to v5, keeps its rows, and gains only the ordering slot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-order-upgrade-'))
  const file = path.join(dir, 'study-notes.db')
  try {
    const old = openDatabase(file)
    // A note exists before the upgrade; it must still be there afterwards.
    createNote(old, { id: 'v4-note', title: '升级前就有的笔记', body: '旧正文' })
    // Recreate the v4 shape of `materials`: no order columns. (v5 adds exactly
    // these five: order_key / order_label / order_kind / order_source /
    // order_set_at — the position, its human label, its scale, where it came
    // from, and when it was set.)
    old.exec('PRAGMA foreign_keys = OFF')
    old.exec(`CREATE TABLE materials_v4 (
      id TEXT PRIMARY KEY, path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL,
      format TEXT NOT NULL, title TEXT, subject TEXT, volume TEXT, semester TEXT, grade TEXT,
      stage TEXT, publisher TEXT, edition TEXT,
      status TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','parsed','scanned','failed')),
      page_count INTEGER, avg_chars_per_page REAL, parsed_sha256 TEXT, parsed_at TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`)
    old.exec(`INSERT INTO materials_v4 (id, path, sha256, size, format, title, status, created_at, updated_at)
              VALUES ('legacy-material', '/books/week7/book.pdf', 'abc', 1, 'pdf', '旧资料', 'registered', '2026-11-07T00:00:00Z', '2026-11-07T00:00:00Z')`)
    old.exec('DROP TABLE materials')
    old.exec('ALTER TABLE materials_v4 RENAME TO materials')
    old.exec('PRAGMA user_version = 4')
    old.close()

    const upgraded = openDatabase(file)
    try {
      // Follow the code's version instead of pinning the literal: a schema bump
      // for an unrelated feature (v6 is the FSRS change) must not turn this
      // green migration test red. Same fix as panel.test.js got in t23.
      assert.equal(Number(upgraded.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
      const columns = upgraded.prepare('PRAGMA table_info(materials)').all().map((row) => row.name)
      for (const column of ['order_key', 'order_label', 'order_kind', 'order_source', 'order_set_at']) {
        assert.ok(columns.includes(column), `missing column ${column}`)
      }
      // Row data from before the upgrade is intact — nothing was rebuilt.
      const row = upgraded.prepare('SELECT * FROM materials WHERE id = ?').get('legacy-material')
      assert.equal(row.title, '旧资料')
      const note = upgraded.prepare('SELECT * FROM notes WHERE id = ?').get('v4-note')
      assert.equal(note.title, '升级前就有的笔记')
      assert.equal(note.body, '旧正文')
      // The old row has no position until it is read; then the path gives one.
      assert.equal(row.order_key, null)
      assert.equal(materialOrderView(row).missing, true)
      const read = ensureMaterialOrder(upgraded, 'legacy-material')
      assert.equal(Number(read.order_key), 7)
      assert.equal(read.order_label, 'week7')
      assert.equal(read.order_source, 'path')
      // v5 added one index and no table: the table list is unchanged by v5.
      assert.equal(upgraded.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'materials_order'").get().n, 0)
      assert.ok(
        upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_materials_order'").get(),
      )
    } finally {
      upgraded.close()
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
