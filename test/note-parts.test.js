import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { openDatabase } from '../src/db.js'
import { exportNotes } from '../src/export-md.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { noteDetail } from '../src/note-route.js'
import { createNote, readNote, searchNotes, updateNote } from '../src/notes.js'
import { restoreRevision } from '../src/revisions.js'
import { createNoteCreateTool } from '../src/tools/note-create.js'
import { createNoteUpdateTool } from '../src/tools/note-update.js'
import { notesInReadingOrder } from '../src/order.js'

function fixture(t, memory = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-note-parts-'))
  const db = openDatabase(memory ? ':memory:' : path.join(dir, 'study-notes.db'))
  const paths = { cacheDir: path.join(dir, 'cache'), assetsDir: path.join(dir, 'assets') }
  for (const target of Object.values(paths)) fs.mkdirSync(target)
  t.after(() => {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { dir, db, paths }
}

function twoMaterials(db, dir) {
  const one = path.join(dir, '晶格讲义.md')
  const two = path.join(dir, '能带讲义.md')
  fs.writeFileSync(one, '# 晶格\n\n晶格具有平移对称性。\n')
  fs.writeFileSync(two, '# 能带\n\n电子能态形成能带。\n')
  return [
    { materialId: registerMaterial(db, one).id, page: 1, quote: '晶格具有平移对称性。' },
    { materialId: registerMaterial(db, two).id, page: 1, quote: '电子能态形成能带。' },
  ]
}

test('one editable body contains explanations and restores through history', (t) => {
  const { db } = fixture(t)
  const note = createNote(db, { title: '来源', body: '原有正文' })
  const body = '原有正文\n\n解释与推导都写在这里。'
  const edited = updateNote(db, note.id, { body })
  assert.equal(edited.body, body)
  assert.deepEqual(edited.revision.changed, ['body'])
  assert.equal(Object.hasOwn(edited, 'addendum'), false)
  restoreRevision(db, note.id, 1)
  assert.equal(readNote(db, note.id).body, note.body)
  restoreRevision(db, note.id, 2)
  assert.equal(readNote(db, note.id).body, body)
})

test('tool stores authored teaching text and keeps verified sources through editing and export', async (t) => {
  const { db, paths, dir } = fixture(t)
  const parts = twoMaterials(db, dir)
  const tool = createNoteCreateTool({ db, paths })
  const body = '## 核心\n周期排列使相邻原子发生耦合。\n\n## 例子\n考虑两个相同原子，原本相同的能级会劈裂。'
  const args = { knowledgePoint: '晶体电子态', parts, body }
  const preview = await tool.execute(args)
  assert.equal(preview.created, 0)
  assert.deepEqual(preview.plan[0].parts.map((part) => part.materialId), parts.map((part) => part.materialId))
  assert.equal(db.prepare('SELECT count(*) AS n FROM notes').get().n, 0)
  const result = await tool.execute({ ...args, confirm: true })
  assert.equal(result.created, 1)
  const note = readNote(db, result.noteId)
  assert.deepEqual(note.parts.map(({ materialId, page, quote }) => ({ materialId, page, quote })), parts)
  assert.deepEqual(note.parts.map((part) => part.verified), [true, true])
  assert.equal(note.body, body)
  assert.equal(note.sources.length, 2)
  const edited = updateNote(db, note.id, { body: body + '\n\n这就是能带的起点。' })
  assert.deepEqual(edited.parts, note.parts)
  const detail = noteDetail({ db }, edited).note
  assert.deepEqual(detail.parts.map((part) => part.materialTitle), ['晶格讲义', '能带讲义'])
  const exported = exportNotes(db, { outDir: path.join(dir, 'export'), stamped: false })
  const md = fs.readFileSync(exported.written[0].file, 'utf8')
  assert.ok(md.includes(edited.body))
  assert.ok(md.includes('[[晶格讲义:P.1]]'))
  assert.ok(md.includes('[[能带讲义:P.1]]'))
  assert.ok(!md.includes(parts[0].quote))
  assert.equal(exported.pageLinks, 2)
})

test('the second bad part identifies its position and leaves no partial note, source or revision', async (t) => {
  const { db, paths, dir } = fixture(t)
  const parts = twoMaterials(db, dir)
  parts[1].quote = '电子能态形成海带。'
  const tool = createNoteCreateTool({ db, paths })
  await assert.rejects(() => tool.execute({ knowledgePoint: '晶体电子态', parts, confirm: true }), /第 2 段对不上/)
  for (const table of ['notes', 'note_sources', 'note_revisions', 'review_state']) {
    assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0)
  }
})

test('direct creation validates parts before persisting any note and stores the actual matched text', (t) => {
  const { db } = fixture(t)
  const loadMaterial = () => ({ ok: true, material: { path: '/lecture.pdf' }, pages: [{ index: 1, text: '前言。\n电子能态具有 周期性。' }] })
  assert.throws(() => createNote(db, { parts: [] }, { loadMaterial }), /引文/)
  assert.throws(() => createNote(db, {
    parts: [{ materialId: 'lecture', page: 1, para: 1, quote: '电子能态具有周期性' }],
  }, { loadMaterial }), /第 1 段对不上/)
  const note = createNote(db, {
    parts: [{ materialId: 'lecture', page: 1, para: 2, quote: '电子能态具有周期性' }],
  }, { loadMaterial })
  assert.equal(note.parts[0].quote, '电子能态具有 周期性')
  assert.equal(note.body, note.parts[0].quote)
})

test('a failed source insert rolls back the note, review row, sources and revision', (t) => {
  const { db } = fixture(t)
  db.exec("CREATE TRIGGER fail_second_part BEFORE INSERT ON note_sources WHEN NEW.ord = 1 BEGIN SELECT RAISE(ABORT, 'test source write fault'); END")
  const loadMaterial = (id) => ({ ok: true, pages: [{ index: 1, text: id === 'one' ? '原文第一段。' : '原文第二段。' }] })
  assert.throws(() => createNote(db, {
    parts: [{ materialId: 'one', quote: '原文第一段。' }, { materialId: 'two', quote: '原文第二段。' }],
  }, { loadMaterial }), /test source write fault/)
  for (const table of ['notes', 'note_sources', 'note_revisions', 'review_state']) {
    assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0)
  }
})

function seedV10(file, fail = false) {
  const db = openDatabase(file)
  createNote(db, { id: 'older', body: '用户可能已编辑过的旧正文', source: { materialId: 'one', page: 2 },
    sources: [{ materialId: 'one', page: 2 }, { materialId: 'two', page: 6 }] })
  createNote(db, { id: 'unanchored', body: '无页码的旧正文' })
  db.prepare("DELETE FROM note_sources WHERE note_id = 'unanchored'").run()
  db.prepare("INSERT INTO graph_edges (from_note,to_note,basis,origin,created_at) VALUES ('older','unanchored','fixture','user','2026-11-10')").run()
  // Remove the v11 columns, leaving the exact pre-migration table shape.
  for (const [table, columns] of [
    ['note_sources', ['quote_text', 'quote_verified']],
  ]) for (const column of columns) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`)
  if (fail) db.exec("CREATE TRIGGER stop_v11 BEFORE UPDATE ON note_sources BEGIN SELECT RAISE(ABORT, 'test migration fault'); END")
  db.exec('PRAGMA user_version = 10')
  db.close()
}

test('v10 migration backs up the three SQLite files and preserves old notes, ordered anchors and edges', (t) => {
  const { dir } = fixture(t)
  const file = path.join(dir, 'study-notes.db')
  seedV10(file)
  const db = openDatabase(file)
  t.after(() => db.close())
  const older = readNote(db, 'older')
  assert.equal(older.body, '用户可能已编辑过的旧正文')
  assert.equal(Object.hasOwn(older, 'addendum'), false)
  assert.deepEqual(older.sources.map(({ materialId, page }) => [materialId, page]), [['one', 2], ['two', 6]])
  assert.deepEqual(older.parts, [])
  const rows = db.prepare('SELECT note_id, ord, quote_text, quote_verified FROM note_sources ORDER BY note_id, ord').all()
  assert.deepEqual(rows.map(Object.values), [
    ['older', 0, older.body, 0], ['older', 1, null, 0], ['unanchored', 0, '无页码的旧正文', 0],
  ])
  assert.equal(db.prepare('SELECT count(*) AS n FROM graph_edges').get().n, 1)
  const files = fs.readdirSync(dir).filter((name) => name.includes('.bak-'))
  assert.equal(files.length, 3)
  const backup = new DatabaseSync(path.join(dir, files.find((name) => !/-(?:shm|wal)$/.test(name))), { readOnly: true })
  try {
    assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 10)
    assert.equal(backup.prepare('SELECT body FROM notes WHERE id = ?').get('older').body, older.body)
    assert.equal(backup.prepare('SELECT count(*) AS n FROM graph_edges').get().n, 1)
  } finally {
    backup.close()
  }
})

test('a failed migration leaves the database at v10 with the original data and a readable backup', (t) => {
  const { dir } = fixture(t)
  const file = path.join(dir, 'study-notes.db')
  seedV10(file, true)
  assert.throws(() => openDatabase(file), /test migration fault/)
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10)
    assert.equal(db.prepare("SELECT count(*) AS n FROM pragma_table_info('notes') WHERE name = 'addendum'").get().n, 0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM notes').get().n, 2)
    assert.equal(db.prepare('SELECT count(*) AS n FROM graph_edges').get().n, 1)
    assert.equal(fs.readdirSync(dir).filter((name) => name.includes('.bak-')).length, 3)
  } finally {
    db.close()
  }
})

function seedV11(file, fail = false) {
  const db = openDatabase(file)
  createNote(db, { id: 'merged', body: '原有摘录', source: { materialId: 'one', page: 2 } })
  updateNote(db, 'merged', { body: '第二版摘录' })
  createNote(db, { id: 'empty', body: '无补充的正文' })
  for (const table of ['notes', 'note_revisions']) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === 'addendum')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN addendum TEXT NOT NULL DEFAULT ''`)
    }
  }
  db.exec("UPDATE notes SET addendum = '推导与例子' WHERE id = 'merged'; UPDATE note_revisions SET addendum = '原先的解释' WHERE note_id = 'merged' AND rev = 1; UPDATE note_revisions SET addendum = '推导与例子' WHERE note_id = 'merged' AND rev = 2;")
  if (fail) db.exec("CREATE TRIGGER fail_merge BEFORE UPDATE ON note_revisions BEGIN SELECT RAISE(ABORT, 'test merge fault'); END")
  db.exec('PRAGMA user_version = 11')
  db.close()
}

test('v11 upgrade merges bodies and every revision exactly once with a readable backup', (t) => {
  const { dir } = fixture(t)
  const file = path.join(dir, 'v11.db')
  seedV11(file)
  let db = openDatabase(file)
  assert.equal(readNote(db, 'merged').body, '第二版摘录\n\n推导与例子')
  assert.equal(readNote(db, 'merged').rev, 2)
  assert.equal(readNote(db, 'empty').body, '无补充的正文')
  for (const table of ['notes', 'note_revisions']) assert.ok(!db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === 'addendum'))
  restoreRevision(db, 'merged', 1)
  assert.equal(readNote(db, 'merged').body, '原有摘录\n\n原先的解释')
  restoreRevision(db, 'merged', 2)
  db.close()
  db = openDatabase(file)
  t.after(() => db.close())
  assert.equal(readNote(db, 'merged').body, '第二版摘录\n\n推导与例子')
  assert.equal(readNote(db, 'merged').source.page, 2)
  const backupPath = fs.readdirSync(dir).find(name => name.startsWith('v11.db.bak-') && !/-(shm|wal)$/.test(name))
  const backup = new DatabaseSync(path.join(dir, backupPath), { readOnly: true })
  try {
    assert.equal(backup.prepare('PRAGMA user_version').get().user_version, 11)
    assert.equal(backup.prepare("SELECT addendum FROM notes WHERE id = 'merged'").get().addendum, '推导与例子')
  } finally { backup.close() }
})

test('a failed v11 merge rolls back body and schema together', (t) => {
  const { dir } = fixture(t)
  const file = path.join(dir, 'failure.db')
  seedV11(file, true)
  assert.throws(() => openDatabase(file), /test merge fault/)
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 11)
    assert.equal(db.prepare("SELECT body FROM notes WHERE id = 'merged'").get().body, '第二版摘录')
    assert.equal(db.prepare("SELECT addendum FROM notes WHERE id = 'merged'").get().addendum, '推导与例子')
  } finally { db.close() }
})

test('written notes save teaching text with simple page sources and work without a selection', async (t) => {
  const { db, paths, dir } = fixture(t)
  const parts = twoMaterials(db, dir)
  const tool = createNoteCreateTool({ db, paths, selections: { require() { throw new Error('no selection') } } })
  const body = '## 为什么会有能带\n先考虑两个原子，再增加到一整排。\n\n## 算例\n取相邻耦合能量为 t。'
  const result = await tool.execute({ knowledgePoint: '能带', body, sources: parts.map(({materialId,page}) => ({materialId,page})) })
  const note = readNote(db, result.noteId)
  assert.equal(note.body, body)
  assert.equal(note.sources.length, 2)
  assert.equal(note.parts.length, 0)
  const conversation = await tool.execute({ knowledgePoint: '口述笔记', body: '用户口述后的完整整理。' })
  assert.equal(readNote(db, conversation.noteId).body, '用户口述后的完整整理。')
  assert.equal(readNote(db, conversation.noteId).source.materialId, null)
  const count = db.prepare('SELECT count(*) AS n FROM notes').get().n
  await assert.rejects(() => tool.execute({ knowledgePoint: '越界', body, sources: [{materialId: parts[0].materialId, page: 1000}] }), /页码/)
  assert.equal(db.prepare('SELECT count(*) AS n FROM notes').get().n, count)
})


test('updating sources replaces the list, follows the new material and can clear it', async (t) => {
  const { db, paths, dir } = fixture(t)
  const parts = twoMaterials(db, dir)
  const create = createNoteCreateTool({ db, paths })
  const update = createNoteUpdateTool({ db, paths })
  assert.ok(update.parameters.properties.sources)
  const source = ({ materialId, page }) => ({ materialId, page })
  const first = await create.execute({ knowledgePoint: '来源更正', body: '需要保留的讲解', sources: [source(parts[0])] })
  const initial = readNote(db, first.noteId)
  const review = db.prepare('SELECT * FROM review_state WHERE note_id = ?').get(first.noteId)
  const changed = await update.execute({ noteId: first.noteId, rev: initial.rev, sources: [source(parts[1])] })
  assert.deepEqual(changed.changed, ['sources'])
  assert.deepEqual(changed.sources.map(source), [source(parts[1])])
  let note = readNote(db, first.noteId)
  assert.equal(note.body, '需要保留的讲解')
  assert.equal(note.rev, initial.rev + 1)
  assert.equal(note.source.materialId, parts[1].materialId)
  assert.equal(searchNotes(db, { sourceMaterialId: parts[0].materialId }).total, 0)
  assert.equal(searchNotes(db, { sourceMaterialId: parts[1].materialId }).total, 1)
  assert.equal(notesInReadingOrder(db, { materialId: parts[1].materialId })[0].source.materialId, parts[1].materialId)
  assert.deepEqual(db.prepare('SELECT * FROM review_state WHERE note_id = ?').get(first.noteId), review)

  const same = await update.execute({ noteId: note.id, rev: note.rev, sources: [source(parts[1])] })
  assert.equal(same.rev, note.rev)
  assert.deepEqual(same.changed, [])
  await assert.rejects(update.execute({ noteId: note.id, rev: initial.rev, sources: [] }), /已更新/)
  const expanded = await update.execute({ noteId: note.id, rev: note.rev, body: '补充后的正文', sources: parts.map(source) })
  assert.deepEqual(expanded.changed, ['body', 'sources'])
  note = readNote(db, first.noteId)
  assert.equal(note.sources.length, 2)
  for (const { materialId } of parts) {
    assert.equal(searchNotes(db, { sourceMaterialId: materialId }).total, 1)
    assert.equal(notesInReadingOrder(db, { materialId })[0].id, note.id)
  }
  const cleared = await update.execute({ noteId: note.id, rev: note.rev, sources: [] })
  assert.deepEqual(cleared.sources, [])
  note = readNote(db, note.id)
  assert.deepEqual(note.sources, [])
  assert.equal(note.source.materialId, null)
  assert.equal(note.source.path, null)
  assert.equal(searchNotes(db, { sourceMaterialId: parts[0].materialId }).total, 0)
})

test('a source edit validates before writing and rolls all changes back on an insert failure', async (t) => {
  const { db, paths, dir } = fixture(t)
  const parts = twoMaterials(db, dir)
  const first = createNote(db, { body: '原正文', source: parts[0] })
  const update = createNoteUpdateTool({ db, paths })
  const snapshot = () => ['notes', 'note_sources', 'note_revisions', 'events', 'review_state']
    .map(table => db.prepare(`SELECT * FROM ${table}`).all())
  const before = snapshot()
  for (const sources of [
    null,
    [{ materialId: 'unknown', page: 1 }],
    [{ materialId: parts[0].materialId, page: 1 }, { materialId: parts[1].materialId, page: 1000 }],
  ]) {
    await assert.rejects(update.execute({ noteId: first.id, rev: first.rev, body: '不能部分保存', sources }))
    assert.deepEqual(snapshot(), before)
  }
  db.exec("CREATE TRIGGER fail_updated_source BEFORE INSERT ON note_sources WHEN NEW.ord = 1 BEGIN SELECT RAISE(ABORT, 'test source update fault'); END")
  await assert.rejects(update.execute({
    noteId: first.id, rev: first.rev, body: '不能部分保存',
    sources: parts.map(({ materialId, page }) => ({ materialId, page })),
  }), /test source update fault/)
  assert.deepEqual(snapshot(), before)
})

test('an unchanged verified anchor keeps its quote while replacing that anchor removes the old evidence', async (t) => {
  const { db, paths, dir } = fixture(t)
  const parts = twoMaterials(db, dir)
  const created = await createNoteCreateTool({ db, paths }).execute({
    knowledgePoint: '引文笔记', body: '整理后的讲解', parts, confirm: true,
  })
  const old = readNote(db, created.noteId)
  const update = createNoteUpdateTool({ db, paths })
  const saved = await update.execute({
    noteId: old.id, rev: old.rev, sources: [{ materialId: parts[0].materialId, page: 1 }],
  })
  const current = readNote(db, old.id)
  assert.deepEqual(current.parts, [old.parts[0]])
  assert.equal(current.sources.length, 1)
  const cleared = await update.execute({ noteId: old.id, rev: saved.rev, sources: [] })
  assert.deepEqual(readNote(db, old.id).parts, [])
  assert.deepEqual(cleared.sources, [])
})
