/**
 * Storage test over the real `node:sqlite` built-in.
 *
 * No native addon, no test framework: `:memory:` proves the schema and the
 * constraints, a temp file proves re-open and the version guard.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

import { SCHEMA_VERSION, SCHEMA_TABLES, getNote, insertNote, journalMode, openDatabase } from '../src/db.js'

/** Create a throwaway directory, run `body`, always clean up. */
function withTempDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-db-'))
  try {
    return body(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('openDatabase applies the whole schema and records its version', () => {
  const db = openDatabase(':memory:')
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => row.name)
    assert.deepEqual(tables, Object.keys(SCHEMA_TABLES).sort())
    assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
  } finally {
    db.close()
  }
})

test('re-opening a database file is non-destructive and settles on WAL', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'study-notes.db')

    const first = openDatabase(file)
    insertNote(first, { id: 'keep', title: '保留这张' })
    first.close()

    const second = openDatabase(file)
    try {
      assert.equal(getNote(second, 'keep').title, '保留这张')
      assert.equal(Number(second.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
      // A real file (not a network share) takes the WAL journal.
      assert.equal(journalMode(second), 'wal')
    } finally {
      second.close()
    }
  })
})

test('a database written by a newer plugin refuses to open', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'study-notes.db')
    const first = openDatabase(file)
    first.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`)
    first.close()

    assert.throws(() => openDatabase(file), /newer than this plugin supports/)
  })
})

test('a note round-trips with its review row', () => {
  const db = openDatabase(':memory:')
  try {
    const now = '2026-11-08T01:30:00.000Z'
    insertNote(db, {
      id: 'note-1',
      title: '轫致辐射与光子发射',
      body: '正文 $P \\propto n_e T^{1/2}$',
      sourcePath: 'ChinaTextbook/物理/选修3-5.pdf',
      sourcePage: 42,
      tags: ['天体物理', '辐射机制'],
      now,
    })
    const note = getNote(db, 'note-1')
    assert.equal(note.title, '轫致辐射与光子发射')
    assert.equal(note.source_page, 42)
    assert.deepEqual(JSON.parse(note.tags), ['天体物理', '辐射机制'])
    assert.equal(note.created_at, now)
    assert.equal(note.preset, 'quiz')
  } finally {
    db.close()
  }
})

test('v13 migration drops note types and normalizes review state without changing its schedule', () => {
  withTempDir((dir) => {
    const file = path.join(dir, 'study-notes.db')
    const old = openDatabase(file)
    insertNote(old, { id: 'old', title: '旧笔记', body: '原有正文' })
    for (const table of ['notes', 'note_revisions']) {
      if (!old.prepare(`PRAGMA table_info(${table})`).all().some(({ name }) => name === 'form')) {
        old.exec(`ALTER TABLE ${table} ADD COLUMN form TEXT NOT NULL DEFAULT 'summary' CHECK (form IN ('quiz', 'ask', 'summary'))`)
      }
    }
    old.exec(`
      INSERT INTO note_revisions (note_id, rev, actor, action, title, body, form, changed, at)
      VALUES ('old', 1, 'model', 'create', '旧笔记', '原有正文', 'summary', '["title","form","body"]', '2026-11-10');
      UPDATE review_state SET preset = 'read', due = '2026-11-10T12:00:00.000Z',
        reviews = 2, stability = 3, stability_fast = 0.6, last_grade = 3 WHERE note_id = 'old';
      PRAGMA user_version = 13;
    `)
    const review = (db) => ({ ...db.prepare("SELECT * FROM review_state WHERE note_id = 'old'").get() })
    const oldReview = review(old)
    old.close()

    const upgraded = openDatabase(file)
    try {
      for (const table of ['notes', 'note_revisions']) {
        assert.equal(upgraded.prepare(`PRAGMA table_info(${table})`).all().some(({ name }) => name === 'form'), false)
      }
      assert.equal(getNote(upgraded, 'old').body, '原有正文')
      assert.deepEqual(review(upgraded), { ...oldReview, preset: 'quiz', learning_step: -1, good_count: 0 })
      const revision = upgraded.prepare("SELECT body, changed FROM note_revisions WHERE note_id = 'old'").get()
      assert.equal(revision.body, '原有正文')
      assert.deepEqual(JSON.parse(revision.changed), ['title', 'body'])
      assert.deepEqual(upgraded.prepare('PRAGMA foreign_key_check').all(), [])
      assert.ok(fs.readdirSync(dir).some((name) => /^study-notes\.db\.bak-/.test(name)))
    } finally {
      upgraded.close()
    }
  })
})

test('events cannot outlive their note (foreign keys are on)', () => {
  const db = openDatabase(':memory:')
  try {
    assert.throws(
      () => db.prepare('INSERT INTO events (note_id, at, action) VALUES (?, ?, ?)').run('ghost', '2026-11-08T00:00:00Z', 'view'),
      /FOREIGN KEY constraint failed/,
    )
  } finally {
    db.close()
  }
})

test('deleting a note cascades to its review row and events', () => {
  const db = openDatabase(':memory:')
  try {
    insertNote(db, { id: 'doomed', title: '要删的' })
    db.prepare('INSERT INTO events (note_id, at, action) VALUES (?, ?, ?)').run('doomed', '2026-11-08T00:00:00Z', 'view')
    db.prepare('DELETE FROM notes WHERE id = ?').run('doomed')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM review_state').get().n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 0)
  } finally {
    db.close()
  }
})

test('an in-memory database reports the journal mode it really got', () => {
  const db = openDatabase(':memory:')
  try {
    // In-memory databases cannot use WAL; the read-back reports what SQLite
    // actually chose instead of the plugin claiming WAL unconditionally.
    assert.equal(journalMode(db), 'memory')
  } finally {
    db.close()
  }
})


test('upgrading v16 for material aliases preserves an in-progress learning step', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-material-v17-'))
  const file = path.join(dir, 'notes.db')
  let db = openDatabase(file)
  try {
    insertNote(db, { id: 'learning', title: 'Learning' })
    db.exec("UPDATE review_state SET learning_step = 1, good_count = 1 WHERE note_id = 'learning'")
    const before = db.prepare('SELECT * FROM review_state').all()
    db.exec('DROP TABLE material_aliases; PRAGMA user_version = 16')
    db.close()
    db = null
    db = openDatabase(file)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
    assert.deepEqual(db.prepare('SELECT * FROM review_state').all(), before)
    assert.deepEqual(db.prepare('SELECT * FROM material_aliases').all(), [])
    const backup = fs.readdirSync(dir).find(name => /\.bak-.*Z$/.test(name))
    assert.ok(backup)
    for (const suffix of ['-wal', '-shm']) assert.ok(fs.existsSync(path.join(dir, backup + suffix)))
    const saved = new DatabaseSync(path.join(dir, backup), { readOnly: true })
    try {
      assert.equal(saved.prepare('PRAGMA user_version').get().user_version, 16)
      assert.deepEqual(saved.prepare('SELECT * FROM review_state').all(), before)
    } finally {
      saved.close()
    }
  } finally {
    db?.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('v17 migration removes only orphan grades and binds subsequent deletions to their note', () => {
  withTempDir(dir => {
    const file = path.join(dir, 'v17.db')
    const old = openDatabase(file)
    insertNote(old, { id: 'keep', title: 'Keep' })
    old.exec(`
      DROP TRIGGER IF EXISTS review_log_append_only_delete;
      CREATE TRIGGER review_log_append_only_delete BEFORE DELETE ON review_log
      BEGIN SELECT RAISE(ABORT, 'append-only'); END;
      INSERT INTO review_log (note_id, at, grade, state_before, state_after)
        VALUES ('keep', '2026-12-01', 3, '{}', '{}'), ('gone', '2026-12-01', 2, '{}', '{}');
      PRAGMA user_version=17;
    `)
    const keep = old.prepare("SELECT * FROM review_log WHERE note_id='keep'").get()
    old.close()
    const db = openDatabase(file)
    try {
      assert.deepEqual(db.prepare('SELECT * FROM review_log').all(), [keep])
      assert.throws(() => db.exec('DELETE FROM review_log'), /append-only/)
      db.exec("DELETE FROM notes WHERE id='keep'")
      assert.deepEqual(db.prepare('SELECT * FROM review_log').all(), [])
    } finally { db.close() }
  })
})
