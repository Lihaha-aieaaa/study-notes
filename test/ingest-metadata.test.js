/**
 * Free metadata from the path, and the registry row that remembers the path
 * without ever copying the file.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { openDatabase } from '../src/db.js'
import { cleanTitle, inferMetadata, matchSubject } from '../src/ingest/metadata.js'
import {
  forgetMaterial,
  getMaterial,
  listMaterials,
  markMaterialParsed,
  materialId,
  registerMaterial,
  sha256OfFile,
} from '../src/ingest/registry.js'
import { buildOrderFixturePdf } from '../test-support/pdf-fixture.js'

const TEXTBOOK = 'ChinaTextbook/初中（五•四学制）/数学/人教版-人民教育出版社/八年级/义务教育教科书（五•四学制）·数学八年级下册.pdf'

test('subject, volume and semester are read off a real textbook path', () => {
  const meta = inferMetadata(TEXTBOOK)
  assert.equal(meta.title, '数学八年级下册')
  assert.equal(meta.subject, '数学')
  assert.equal(meta.volume, '下册')
  assert.equal(meta.semester, '第二学期')
  assert.equal(meta.grade, '八年级')
  assert.equal(meta.stage, '初中')
  assert.equal(meta.edition, '人教版')
  assert.equal(meta.publisher, '人民教育出版社')
  assert.equal(meta.schooling, '五•四学制')
  // Every value records which path piece it came from.
  assert.equal(meta.evidence.subject, '数学')
})

test('a path with nothing to go on leaves the fields empty instead of guessing', () => {
  const meta = inferMetadata('/tmp/downloads/scan_0012.pdf')
  assert.equal(meta.subject, null)
  assert.equal(meta.volume, null)
  assert.equal(meta.semester, null)
  assert.equal(meta.grade, null)
  assert.equal(meta.stage, null)
  assert.equal(meta.publisher, null)
  assert.equal(meta.title, 'scan_0012')
})

test('senior-high volumes and 全一册 are recognised', () => {
  const compulsory = inferMetadata('ChinaTextbook/高中/物理/人教版-人民教育出版社/普通高中教科书·物理必修 第一册.pdf')
  assert.equal(compulsory.volume, '必修1')
  assert.equal(compulsory.stage, '高中')
  assert.equal(compulsory.semester, null)

  const selective = inferMetadata('ChinaTextbook/高中/化学/普通高中教科书·化学选择性必修3 有机化学基础.pdf')
  assert.equal(selective.volume, '选择性必修3')

  const whole = inferMetadata('ChinaTextbook/初中/体育/义务教育教科书·体育与健康八年级全一册.pdf')
  assert.equal(whole.volume, '全一册')
  // A full-year book cannot be assigned to one semester.
  assert.equal(whole.semester, null)
  assert.equal(whole.subject, '体育与健康')
})

test('the longest subject name wins', () => {
  assert.equal(matchSubject('生物'), '生物学')
  assert.equal(matchSubject('生物学'), '生物学')
  assert.equal(matchSubject('地理图册'), '地理图册')
  assert.equal(matchSubject('地理'), '地理')
  assert.equal(matchSubject('数学'), '数学')
  assert.equal(matchSubject('人教版-人民教育出版社'), null)
})

test('boilerplate prefixes are stripped from the title', () => {
  assert.equal(cleanTitle('义务教育教科书（五•四学制）·数学八年级下册'), '数学八年级下册')
  assert.equal(cleanTitle('普通高中教科书·物理选择性必修 第三册'), '物理选择性必修 第三册')
  assert.equal(cleanTitle('代数.epub'), '代数.epub')
})

// --- registry -------------------------------------------------------------

function withTempDb(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-registry-'))
  const db = openDatabase(path.join(dir, 'study-notes.db'))
  try {
    return body({ dir, db })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('registering records the path, hash and size — and only that', () => withTempDb(({ dir, db }) => {
  const file = path.join(dir, 'books', TEXTBOOK.split('/').slice(-1)[0])
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buildOrderFixturePdf())
  const hash = sha256OfFile(file)
  const size = fs.statSync(file).size

  const row = registerMaterial(db, file)
  assert.equal(row.path, path.resolve(file))
  assert.equal(row.sha256, hash)
  assert.equal(row.size, size)
  assert.equal(row.format, 'pdf')
  assert.equal(row.status, 'registered')
  assert.equal(row.subject, '数学')
  assert.equal(row.volume, '下册')
  assert.equal(row.semester, '第二学期')
  assert.equal(row.grade, '八年级')
  // The registry is a table, not a file store.
  assert.deepEqual(fs.readdirSync(path.join(dir, 'books')), [path.basename(file)])
}))

test('re-registering is idempotent and keeps the parse outcome', () => withTempDb(({ dir, db }) => {
  const file = path.join(dir, 'book.pdf')
  fs.writeFileSync(file, buildOrderFixturePdf())
  const first = registerMaterial(db, file)
  markMaterialParsed(db, first.id, {
    sha256: first.sha256,
    status: 'parsed',
    pageCount: 2,
    avgCharsPerPage: 10,
  })
  const second = registerMaterial(db, file)
  assert.equal(second.id, first.id)
  assert.equal(second.status, 'parsed')
  assert.equal(second.page_count, 2)
  assert.equal(second.avg_chars_per_page, 10)
  assert.equal(listMaterials(db).length, 1)
}))

test('a material id follows the path, and forgetting it leaves the file alone', () => withTempDb(({ dir, db }) => {
  const a = path.join(dir, 'a.pdf')
  const b = path.join(dir, 'b.pdf')
  fs.writeFileSync(a, buildOrderFixturePdf())
  fs.writeFileSync(b, buildOrderFixturePdf())
  const rowA = registerMaterial(db, a)
  const rowB = registerMaterial(db, b)
  assert.notEqual(rowA.id, rowB.id)
  assert.equal(materialId(a), rowA.id)

  assert.equal(forgetMaterial(db, rowA.id), true)
  assert.equal(getMaterial(db, rowA.id), undefined)
  assert.equal(fs.existsSync(a), true, 'forgetting a material must not delete the book')
  assert.equal(forgetMaterial(db, rowA.id), false)
}))

test('a newer schema refusal is not re-tested here', () => withTempDb(({ db }) => {
  // `materials` has to be part of the checked schema, otherwise a v1 database
  // would come back without the ingest table.
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => row.name)
  assert.ok(tables.includes('materials'))
}))
