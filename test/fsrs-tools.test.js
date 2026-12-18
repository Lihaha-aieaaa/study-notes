/**
 * t29 (cont.): the three model-facing FSRS tools.
 *
 * Contract points these tests exist for:
 *  - `study_review_queue` is read-only: it answers "what is due" or forecasts
 *    days, and writes nothing;
 *  - `study_review_record` is append-only: it appends one event + moves one
 *    note, then reads back;
 *  - `study_params` `get` is read-only and `propose` **writes nothing** — the
 *    parameter table and the active version are unchanged afterwards;
 *  - **time is injected by the Host**: none of the three parameter schemas has a
 *    time field, and passing an `at`-like argument cannot change the stored
 *    review instant.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { GRADES } from '../src/fsrs.js'
import { activeParams, currentVersion, listParams, listReviewLog } from '../src/review-log.js'
import { createToolDefinitions } from '../src/tools/index.js'

/** The Host-supplied clock these tests use. */
const HOST_NOW = '2026-11-08T14:00:00.000Z'

/** Temp database + the three tool definitions bound to a fake Host clock. */
async function withTools(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-fsrs-tools-'))
  const db = openDatabase(':memory:')
  try {
    let now = HOST_NOW
    const definitions = createToolDefinitions({
      db,
      paths: {},
      selections: {},
      now: () => now,
    })
    const tools = new Map(definitions.map((definition) => [definition.name, definition]))
    const run = (name, args) => tools.get(name).execute(args, { callId: `test-${name}`, arguments: args, signal: new AbortController().signal })
    for (const id of ['n1', 'n2', 'n3']) {
      insertNote(db, { id, title: `笔记 ${id}`, now: '2026-11-08T09:00:00.000Z' })
    }
    return await body({
      db,
      tools,
      run,
      setNow: (value) => { now = value },
    })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('the three tools declare no time field — the Host owns the clock', async () => {
  await withTools(async ({ tools }) => {
    for (const name of ['study_review_queue', 'study_review_record', 'study_params']) {
      assert.ok(tools.has(name), `${name} must be registered`)
      const properties = Object.keys(tools.get(name).parameters.properties)
      for (const forbidden of ['at', 'now', 'time', 'timestamp', 'date', 'when', 'today']) {
        assert.ok(!properties.includes(forbidden), `${name} must not accept "${forbidden}"`)
      }
    }
  })
})

test('study_review_queue is read-only, lists what is due, and can forecast days', async () => {
  await withTools(async ({ db, run }) => {
    const beforeNotes = db.prepare('SELECT COUNT(*) AS n FROM notes').get().n
    const beforeLog = listReviewLog(db).length

    const queue = await run('study_review_queue', {})
    assert.equal(queue.ok, true)
    assert.equal(queue.readOnly, true)
    assert.equal(queue.now, HOST_NOW, 'the answer quotes the Host clock')
    assert.ok(queue.paramsVersion.length > 0)
    // Every note is due: three fresh notes have no schedule yet.
    assert.equal(queue.notes.length, 3)
    assert.equal(queue.dueCount, 3)
    assert.equal(listReviewLog(db).length, beforeLog, 'queue must not append events')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, beforeNotes)

    const limited = await run('study_review_queue', { limit: 2 })
    assert.equal(limited.notes.length, 2)

    const preview = await run('study_review_queue', { previewDays: 5 })
    assert.equal(preview.preview.length, 5)
    assert.equal(preview.preview[0].day, '2026-11-08')
    const total = preview.preview.reduce((sum, row) => sum + row.count, 0)
    assert.ok(total <= 3, 'forecast counts follow the same three notes')

    const one = await run('study_review_queue', { noteId: 'n2' })
    assert.deepEqual(one.notes.map((note) => note.noteId), ['n2'])
  })
})

test('study_review_record appends one event at the Host instant and reads it back', async () => {
  await withTools(async ({ db, run, setNow }) => {
    const first = await run('study_review_record', { noteId: 'n1', grade: GRADES.GOOD, confirmed: true })
    assert.equal(first.ok, true)
    assert.equal(first.verified, true)
    assert.equal(first.at, HOST_NOW)
    assert.equal(first.gradeLabel, '会了')
    assert.equal(listReviewLog(db, { noteId: 'n1' }).length, 1)
    assert.equal(first.after.reviews, 1)

    // The model cannot back-date a review: an extra `at` argument is ignored, and
    // the stored instant is whatever the Host clock says at call time.
    setNow('2026-11-09T08:00:00.000Z')
    const sneaky = await run('study_review_record', { noteId: 'n1', grade: GRADES.AGAIN, at: '1999-01-01T00:00:00.000Z', confirmed: true })
    assert.equal(sneaky.at, '2026-11-09T08:00:00.000Z')
    const log = listReviewLog(db, { noteId: 'n1' })
    assert.equal(log.length, 2)
    assert.equal(log[1].at, '2026-11-09T08:00:00.000Z')
    assert.equal(log[1].grade, GRADES.AGAIN)
    assert.equal(log[1].stateBefore.reviews, 1, 'the event records the state before it')
    // Two grades on the same note move only that note.
    assert.equal(db.prepare("SELECT reviews FROM review_state WHERE note_id = 'n2'").get().reviews, 0)
  })
})

test('study_review_record refuses unknown notes and out-of-range grades', async () => {
  await withTools(async ({ db, run }) => {
    await assert.rejects(run('study_review_record', { noteId: 'ghost', grade: GRADES.GOOD, confirmed: true }), /没有这张笔记/)
    await assert.rejects(run('study_review_record', { noteId: 'n1', grade: 5, confirmed: true }), /评分必须是 1–4/)
    await assert.rejects(run('study_review_record', { noteId: '', grade: GRADES.GOOD, confirmed: true }), /noteId 不能为空/)
    assert.equal(listReviewLog(db).length, 0, 'no half-written events')
  })
})

test('study_params get is read-only and reports the active version', async () => {
  await withTools(async ({ db, run }) => {
    // First read initialises the built-in default (a fresh database has none).
    const got = await run('study_params', { action: 'get' })
    assert.equal(got.ok, true)
    assert.equal(got.wrote, false)
    assert.ok(got.activeVersion.length > 0)
    assert.equal(got.params.version, got.activeVersion)
    assert.equal(got.params.params.w.length, 34)
    // ...and every later read is a pure read: same version, same row count.
    const versions = listParams(db).length
    const again = await run('study_params', { action: 'get' })
    assert.equal(again.activeVersion, got.activeVersion)
    assert.equal(listParams(db).length, versions, 'get must not register anything')

    const byVersion = await run('study_params', { action: 'get', version: got.activeVersion })
    assert.equal(byVersion.params.version, got.activeVersion)
    await assert.rejects(run('study_params', { action: 'get', version: 'nope' }), /没有这个参数版本/)
  })
})

test('study_params propose computes a diff but writes nothing at all', async () => {
  await withTools(async ({ db, run }) => {
    await run('study_review_record', { noteId: 'n1', grade: GRADES.GOOD, confirmed: true })
    await run('study_review_record', { noteId: 'n2', grade: GRADES.EASY, confirmed: true })

    const beforeVersions = listParams(db).length
    const beforeActive = currentVersion(db)
    const beforeStates = db.prepare('SELECT note_id, stability, difficulty, due, params_version FROM review_state ORDER BY note_id').all()

    // A candidate that stretches intervals: it must show up as "would change".
    const proposal = await run('study_params', {
      action: 'propose',
      params: { requestRetention: 0.75 },
      weights: [0.9, 2.5, 6.5, 24, 5.2, 1.3, 0.9, 0.03, 1.6, 0.14, 1.05, 2.1, 0.08, 0.32, 1.6, 0.23, 2.9],
      sampleSize: 2,
    })
    assert.equal(proposal.ok, true)
    assert.equal(proposal.action, 'propose')
    assert.equal(proposal.wrote, false)
    assert.equal(proposal.proposal.applied, false)
    assert.equal(proposal.proposal.noWrite, true)
    assert.ok(proposal.proposal.changedCount >= 1, 'a different parameter set should move at least one note')
    assert.ok(proposal.proposal.sample.length <= 2)

    // The whole point: nothing was written.
    assert.equal(listParams(db).length, beforeVersions, 'propose must not register a version')
    assert.equal(currentVersion(db), beforeActive, 'propose must not switch the active version')
    assert.deepEqual(
      db.prepare('SELECT note_id, stability, difficulty, due, params_version FROM review_state ORDER BY note_id').all(),
      beforeStates,
      'propose must not touch any schedule row',
    )
    const record = JSON.parse(JSON.stringify(activeParams(db)))
    assert.equal(record.version, beforeActive)

    // Bad candidates are refused instead of silently used.
    await assert.rejects(run('study_params', { action: 'propose', weights: [1, 2, 3] }), /17 个有限数字/)
    await assert.rejects(run('study_params', { action: 'propose', params: { requestRetention: 2 } }), /requestRetention/)
    assert.equal(listParams(db).length, beforeVersions)
  })
})
