import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openDatabase, insertNote } from '../src/db.js'
import { deleteNote, recordEvent } from '../src/notes.js'
import { createQuizStartTool } from '../src/tools/quiz-start.js'

const now = () => '2026-12-20T08:00:00.000Z'
function setup(t, file = ':memory:') {
  const db = openDatabase(file)
  t.after(() => { if (db.isOpen) db.close() })
  for (const id of ['a', 'b']) insertNote(db, { id, title: 'same', body: 'fixture', now: now() })
  return db
}
function ask(db, noteId, args = {}) {
  return createQuizStartTool({ db, now }).execute({ noteId, ...args })
}
const mark = (db, noteId, followUp) => ask(db, noteId, { followUp })
function protectedTables(db) {
  return ['notes', 'note_revisions', 'quiz_sets', 'review_log', 'review_state', 'fsrs_active', 'fsrs_params', 'graph_edges', 'note_sources']
    .map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all())
}

test('pending steps survive a new connection without changing the note, past angles or any review state', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-follow-up-'))
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  const file = path.join(dir, 'sample.db')
  const db = setup(t, file)
  await ask(db, 'a', { questions: [{kind:'units', prompt:'A?', answer:'hidden'}] })
  const before = protectedTables(db)
  const old = await ask(db, 'a')
  assert.equal('pending' in old, false)
  const { pending } = await mark(db, 'a', { add: [' unit scale ', 'unit scale', 'sign'] })
  assert.deepEqual(pending.map(x => x.step), ['unit scale', 'sign'])
  db.close()
  const reopened = openDatabase(file)
  try {
    const after = await ask(reopened, 'a')
    assert.deepEqual(after, { ...old, pending })
    assert.deepEqual(after.angles, ['units'])
    assert.deepEqual((await mark(reopened, 'a', { add: ['sign'] })).pending, pending)
    assert.deepEqual(protectedTables(reopened), before)
  } finally {
    reopened.close()
  }
})

test('only independently resolved step IDs for this note disappear, not another result or another note', async t => {
  const db = setup(t)
  recordEvent(db, 'a', 'answer', {actor: 'model', result: 'other', now: now()})
  recordEvent(db, 'a', 'view', {actor: 'model', result: 'quiz-gap:x', now: now()})
  const prior = db.prepare('SELECT * FROM events').all()
  const [one, two] = (await mark(db, 'a', { add: ['x','y'] })).pending
  assert.equal((await ask(db, 'b')).pending, undefined)
  const b = (await mark(db, 'b', { add: ['x'] })).pending[0]
  const updated = await mark(db, 'a', { resolved: [one.id, b.id], add: ['z'] })
  assert.deepEqual(updated.pending.map(x => x.step), ['y','z'])
  assert.deepEqual((await ask(db, 'b')).pending, [b])
  assert.deepEqual((await mark(db, 'a', { resolved: [two.id, updated.pending[1].id] })).pending, [])
  assert.equal((await ask(db, 'a')).pending, undefined)
  deleteNote(db, 'b')
  assert.deepEqual(db.prepare('SELECT * FROM events').all(), prior)
})

test('malformed updates, mixed requests and a failed insert leave earlier steps intact', async t => {
  const db = setup(t)
  const {pending} = await mark(db, 'a', {add:['start']})
  const id = pending[0].id
  for (const followUp of [null, {}, {add:[' ']}, {add: 'x'}, {resolved: [1.25]}, {resolved:[id],add:[false]}]) {
    await assert.rejects(mark(db, 'a', followUp))
  }
  await assert.rejects(ask(db, 'a', {questions:[], followUp:{resolved:[id]}}))
  db.exec("CREATE TRIGGER stop_insert BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'blocked'); END")
  await assert.rejects(mark(db, 'a', {resolved:[id],add:['other']}), /blocked/)
  assert.deepEqual((await ask(db, 'a')).pending, pending)
})
