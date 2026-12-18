/**
 * The note layer: create / read / update / delete / search, the source anchor,
 * and the two promises the milestone actually makes —
 *
 *  1. a note written in one process is readable in **another** process (not
 *     just another connection), with its body and its file+page anchor intact;
 *  2. an old (v2) database upgrades in place instead of being thrown away.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SCHEMA_VERSION, V3_NOTE_COLUMNS, openDatabase } from '../src/db.js'
import {
  createNote,
  deleteNote,
  deriveTitle,
  findNotes,
  listDueNotes,
  listTags,
  newNoteId,
  normalizeSource,
  readNote,
  recordEvent,
  updateNote,
} from '../src/notes.js'

/** Throwaway directory, always cleaned up. */
function withTempDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-notes-'))
  try {
    return body(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** One note with the full anchor, used by several tests. */
function seedNote(db, overrides = {}) {
  return createNote(db, {
    title: '法拉第电磁感应定律',
    body: '感应电动势 $\\varepsilon = -\\tfrac{d\\Phi}{dt}$，负号表示阻碍磁通变化。',
    tags: ['电磁感应', '物理'],
    images: ['3f9c0b1d2e4f5a6b/fig-001.jpg'],
    source: {
      path: '/books/物理/选择性必修第二册.pdf',
      materialId: '3f9c0b1d2e4f5a6b',
      page: 42,
      pageEnd: 42,
      paraStart: 2,
      paraEnd: 3,
      selectionId: 's-abc123',
    },
    ...overrides,
  })
}

test('a note keeps its body and its file+page anchor', () => {
  const db = openDatabase(':memory:')
  try {
    const note = seedNote(db)
    assert.match(note.body, /varepsilon/)
    assert.equal(note.source.path, '/books/物理/选择性必修第二册.pdf')
    assert.equal(note.source.page, 42)
    assert.equal(note.source.pageEnd, 42)
    assert.equal(note.source.paraStart, 2)
    assert.equal(note.source.paraEnd, 3)
    assert.equal(note.source.materialId, '3f9c0b1d2e4f5a6b')
    assert.equal(note.source.selectionId, 's-abc123')
    assert.deepEqual(note.images, ['3f9c0b1d2e4f5a6b/fig-001.jpg'])
    assert.deepEqual(note.tags, ['电磁感应', '物理'])
    // Pushed by default: a due date exists the moment the note does.
    assert.equal(note.review.due, note.createdAt)
    assert.equal(note.review.preset, 'quiz')
  } finally {
    db.close()
  }
})

test('a note written by one process is readable by another', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'study-notes.db')
    const writer = openDatabase(file)
    const created = seedNote(writer)
    writer.close()

    // A real second process: no shared module instance, no shared connection.
    const script = `
      import { openDatabase } from ${JSON.stringify(path.resolve(import.meta.dirname, '..', 'src', 'db.js'))}
      import { readNote } from ${JSON.stringify(path.resolve(import.meta.dirname, '..', 'src', 'notes.js'))}
      const db = openDatabase(${JSON.stringify(file)})
      const note = readNote(db, ${JSON.stringify(created.id)})
      db.close()
      process.stdout.write(JSON.stringify(note))
    `
    const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
    const reopened = JSON.parse(output)

    assert.equal(reopened.id, created.id)
    assert.equal(reopened.title, '法拉第电磁感应定律')
    assert.equal(reopened.body, created.body, 'body must survive the process boundary')
    assert.equal(reopened.source.path, '/books/物理/选择性必修第二册.pdf')
    assert.equal(reopened.source.page, 42)
    assert.deepEqual(reopened.images, ['3f9c0b1d2e4f5a6b/fig-001.jpg'])
  })
})

test('a v2 database upgrades in place and keeps its rows', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'study-notes.db')
    const old = openDatabase(file)
    // Recreate the v2 shape: drop the v3 columns by rebuilding the two tables.
    old.exec('PRAGMA foreign_keys = OFF')
    old.exec(`CREATE TABLE notes_v2 (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
      source_path TEXT, source_page INTEGER,
      form TEXT NOT NULL CHECK (form IN ('quiz','ask','summary')),
      tags TEXT NOT NULL DEFAULT '[]', skill_name TEXT, skill_version TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`)
    old.exec(`INSERT INTO notes_v2 (id, title, body, source_path, source_page, form, tags, created_at, updated_at)
              VALUES ('legacy', '旧笔记', '旧正文', '/books/a.pdf', 7, 'quiz', '["旧标签"]', '2026-11-07T00:00:00Z', '2026-11-07T00:00:00Z')`)
    // v2 predates the grading ledger and its live-note trigger.
    old.exec('DROP TRIGGER review_log_append_only_delete')
    old.exec('DROP TABLE notes')
    old.exec('ALTER TABLE notes_v2 RENAME TO notes')
    old.exec('PRAGMA user_version = 2')
    old.close()

    const migrated = openDatabase(file)
    try {
      assert.equal(Number(migrated.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
      const columns = migrated.prepare('PRAGMA table_info(notes)').all().map((row) => row.name)
      for (const [column] of V3_NOTE_COLUMNS) assert.ok(columns.includes(column), `missing column ${column}`)
      const legacy = readNote(migrated, 'legacy')
      assert.equal(legacy.title, '旧笔记')
      assert.equal(legacy.source.page, 7)
      assert.deepEqual(legacy.tags, ['旧标签'])
      // The new columns default to sane values rather than NULL-crashing.
      assert.deepEqual(legacy.images, [])
      assert.equal(legacy.origin, 'model')
    } finally {
      migrated.close()
    }
  })
})

test('the source anchor is normalised, not trusted', () => {
  assert.deepEqual(normalizeSource({ page: 5, pageEnd: 3 }), {
    path: null,
    page: 3,
    pageEnd: 5,
    materialId: null,
    paraStart: null,
    paraEnd: null,
    selectionId: null,
  })
  assert.equal(normalizeSource({ page: 5 }).pageEnd, 5)
  assert.equal(normalizeSource({ page: -2 }).page, null)
  assert.equal(normalizeSource({ path: '   ' }).path, null)
})

test('an empty body is refused instead of stored', () => {
  const db = openDatabase(':memory:')
  try {
    assert.throws(() => createNote(db, { title: 'x', body: '   ' }), /body is empty/)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0)
  } finally {
    db.close()
  }
})

test('editing records who changed what, without copying the text', () => {
  const db = openDatabase(':memory:')
  try {
    const note = seedNote(db)
    const edited = updateNote(db, note.id, { title: '我的标题', tags: ['电磁感应'] }, { actor: 'user', now: '2026-11-08T03:00:00.000Z' })
    assert.equal(edited.title, '我的标题')
    assert.deepEqual(edited.tags, ['电磁感应'])
    assert.equal(edited.updatedAt, '2026-11-08T03:00:00.000Z')

    const events = db.prepare('SELECT * FROM events WHERE note_id = ? AND action = ?').all(note.id, 'edit')
    assert.equal(events.length, 1)
    assert.equal(events[0].actor, 'user')
    assert.deepEqual(JSON.parse(events[0].result), { changed: ['title', 'tags'] })
    // The log holds field names, not bodies.
    assert.doesNotMatch(events[0].result, /varepsilon/)
  } finally {
    db.close()
  }
})

test('an update with nothing changed writes no event', () => {
  const db = openDatabase(':memory:')
  try {
    const note = seedNote(db)
    const same = updateNote(db, note.id, { title: note.title, body: note.body })
    assert.equal(same.title, note.title)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 0)
  } finally {
    db.close()
  }
})

test('search matches title, body and tag, and treats % as a literal', () => {
  const db = openDatabase(':memory:')
  try {
    seedNote(db)
    createNote(db, { title: '100% 效率', body: '理想变压器', tags: ['变压器'] })

    assert.equal(findNotes(db, { query: '法拉第' }).length, 1)
    assert.equal(findNotes(db, { query: 'varepsilon' }).length, 1)
    assert.equal(findNotes(db, { tag: '变压器' }).length, 1)
    assert.equal(findNotes(db, { query: '100%' }).length, 1)
    // A bare % is a literal here: it matches the one note that contains "%",
    // not every row (which is what an unescaped LIKE would do).
    assert.equal(findNotes(db, { query: '%' }).length, 1)
    assert.equal(findNotes(db, { query: '_' }).length, 0)
    assert.equal(findNotes(db, { query: '法拉第', tag: '变压器' }).length, 0)
    assert.equal(findNotes(db, {}).length, 2)
  } finally {
    db.close()
  }
})

test('the tag index counts notes, not occurrences', () => {
  const db = openDatabase(':memory:')
  try {
    seedNote(db)
    seedNote(db, { title: '第二张' })
    const tags = listTags(db)
    assert.deepEqual(tags.find((entry) => entry.tag === '电磁感应'), { tag: '电磁感应', notes: 2 })
  } finally {
    db.close()
  }
})

test('due notes come back soonest first and only when due', () => {
  const db = openDatabase(':memory:')
  try {
    createNote(db, { title: '早', body: 'a', push: true, now: '2026-11-08T01:00:00.000Z' })
    createNote(db, { title: '晚', body: 'b', push: true, now: '2026-11-08T05:00:00.000Z' })
    createNote(db, { title: '不排期', body: 'c', push: false })
    const due = listDueNotes(db, { now: '2026-11-08T06:00:00.000Z' })
    assert.deepEqual(due.map((note) => note.title), ['早', '晚'])
    assert.equal(listDueNotes(db, { now: '2026-11-08T00:30:00.000Z' }).length, 0)
  } finally {
    db.close()
  }
})

test('deleting a note takes its events and review row with it', () => {
  const db = openDatabase(':memory:')
  try {
    const note = seedNote(db)
    recordEvent(db, note.id, 'view', { actor: 'model' })
    assert.equal(deleteNote(db, note.id), true)
    assert.equal(readNote(db, note.id), undefined)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM review_state').get().n, 0)
    assert.equal(deleteNote(db, 'missing'), false)
  } finally {
    db.close()
  }
})

test('note ids sort by creation time and stay URL-safe', () => {
  const early = newNoteId(new Date('2026-11-08T01:00:00.000Z'))
  const late = newNoteId(new Date('2026-11-08T02:00:00.000Z'))
  assert.match(early, /^n-\d{8}T\d{6}Z-[0-9a-f]{6}$/)
  assert.ok(early < late, `${early} should sort before ${late}`)
  assert.equal(encodeURIComponent(early), early)
})

test('a title is derived from the body, placeholders excluded', () => {
  assert.equal(deriveTitle('[图]\n第一行有意义的话\n第二行'), '第一行有意义的话')
  assert.equal(deriveTitle('   '), '未命名笔记')
  assert.equal(deriveTitle('一'.repeat(60)).length, 37)
})
