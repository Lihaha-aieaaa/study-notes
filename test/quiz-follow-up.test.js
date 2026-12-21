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


test('exam evidence survives reopening, preserves different years and stays separate from learning history', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exam-evidence-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'sample.db')
  const db = setup(t, file)
  const before = protectedTables(db)
  const early = { course:'C', topic:'period', sources:['2021 Q1(b)'], formulaSupport:'zone boundary', task:'derive period' }
  const later = { ...early, sources:['2025 Q1(c)'], formulaSupport:'period', task:'compute field' }
  const save = (...items) => ask(db, 'a', { examEvidence: { add:items } })
  assert.equal((await save(early, later, early)).examEvidence.length, 2)
  const n = db.prepare('SELECT total_changes() n').get().n
  await save(early)
  assert.equal(db.prepare('SELECT total_changes() n').get().n, n)
  await save({ ...later, task:'apply to voltage' }, { ...early, topic:'field' }, { ...early, course:'other' })
  assert.equal((await ask(db, 'b')).examEvidence, undefined)
  assert.deepEqual(protectedTables(db), before)
  db.close()
  const again = openDatabase(file)
  t.after(() => again.close())
  const { examEvidence: rows } = await ask(again, 'a', { examEvidence:{ details:true } })
  assert.deepEqual(rows.map(x => x.task), ['derive period','apply to voltage','derive period','derive period'])
  await assert.rejects(ask(again, 'b', { examEvidence:{ remove:[rows[0].id] } }))
  assert.equal((await ask(again, 'a', { examEvidence:{ remove:[rows[0].id] } })).examEvidence.length, 3)
  assert.deepEqual(protectedTables(again), before)
  deleteNote(again, 'a')
  assert.equal(again.prepare("SELECT count(*) n FROM events WHERE note_id='a'").get().n, 0)
})

test('exam edits are atomic and cannot masquerade as a quiz, a gap or grading', async t => {
  const db = setup(t)
  const item = { course:'C', topic:'period', sources:['Q1(b)'], formulaSupport:'zone boundary', task:'derive' }
  const examEvidence = { add:[item] }
  await mark(db, 'a', { add:['sign'] })
  const before = await ask(db, 'a')
  for (const other of [{ questions:[] }, { followUp:{ add:['bad'] } }, { fire:[] }]) {
    await assert.rejects(ask(db, 'a', { examEvidence, ...other }))
  }
  await assert.rejects(ask(db, 'a', { examEvidence:{ add:[item, { ...item, sources:['  '] }] } }))
  await assert.rejects(ask(db, 'a', { examEvidence:{ add:[item], remove:[before.pending[0].id] } }))
  assert.deepEqual(await ask(db, 'a'), before)
})

test('same exam pattern stays compact, with optional year in provenance; resolving a gap leaves exam evidence intact', async t => {
  const db = setup(t)
  const pattern = { course:'physics', topic:'period', formulaSupport:'zone', task:'derive' }
  const add = [{ ...pattern, sources:['Sheet A p3','paper 2021 Q1'] }]
  const [gap] = (await mark(db, 'a', { add:['direction'] })).pending
  await ask(db, 'a', { examEvidence:{ add } })
  const note = await ask(db, 'a')
  assert.deepEqual(note.examEvidence, [{ ...pattern, sourceCount:2 }])
  assert.deepEqual(note.pending, [gap])
  await mark(db, 'a', { resolved:[gap.id] })
  assert.deepEqual((await ask(db, 'a')).examEvidence, note.examEvidence)
  assert.equal((await ask(db, 'a')).pending, undefined)
})
