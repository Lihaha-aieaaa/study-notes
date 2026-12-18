/**
 * t29: the FSRS parameter-changing skeleton.
 *
 * The user's decision (2026-11-08): fitting parameters from history is out of
 * scope, but **changing parameters must work**. That only holds if the schedule
 * is a derived value over an append-only ledger, so these tests pin exactly the
 * four pieces plus the four review-flow defaults:
 *
 *  1. every review appends one immutable event (time, grade, parameter version,
 *     state before/after) — SQL triggers enforce "append-only", not just code;
 *  2. parameter versions are rows, one version in force, queryable;
 *  3. replay is a pure function: same input twice → identical output, no clock;
 *  4. switching parameters is atomic, and rolling back is "switch back and
 *     replay" — proven field-by-field, with no snapshot table anywhere.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { SCHEMA_TABLES, insertNote, openDatabase } from '../src/db.js'
import {
  DEFAULT_PARAMS,
  DEFAULT_PARAMS_VERSION,
  GRADES,
  addDays,
  intervalDaysFor,
  learningStepDays,
  replay,
  retrievability,
  sanitizeParams,
  scheduleNext,
  statesEqual,
} from '../src/fsrs.js'
import {
  ReviewLogError,
  activateParams,
  appendReview,
  currentVersion,
  ensureDefaultParams,
  getParams,
  listParams,
  listReviewLog,
  readStates,
  recordCorrection,
  recordGrade,
  registerParams,
  replayUnder,
} from '../src/review-log.js'
import {
  carryOver,
  dayOf,
  planDay,
} from '../src/schedule.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** Temp dir + in-memory db with `count` notes, awaited for cleanup symmetry. */
async function withDb(body, { notes = 2 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-fsrs-'))
  const db = openDatabase(':memory:')
  try {
    const ids = []
    for (let index = 0; index < notes; index += 1) {
      const id = `n${index + 1}`
      insertNote(db, { id, title: `笔记 ${index + 1}`, now: '2026-11-08T09:00:00.000Z' })
      ids.push(id)
    }
    return await body({ dir, db, ids })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** A second parameter set that produces different intervals. */
function variantParams(multiplier = 1.6) {
  const w = [...DEFAULT_PARAMS.w]
  w[2] = w[2] * multiplier
  w[3] = w[3] * multiplier
  return { ...DEFAULT_PARAMS, w }
}

test('every review appends one immutable event with time, grade, params and prior state', async () => {
  await withDb(async ({ db }) => {
    const version = ensureDefaultParams(db, { now: '2026-11-08T10:00:00.000Z' })
    const first = recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-08T11:00:00.000Z' })
    const second = recordGrade(db, { noteId: 'n1', grade: GRADES.AGAIN, at: '2026-11-12T11:00:00.000Z' })

    const log = listReviewLog(db)
    assert.equal(log.length, 2)
    const [a, b] = log
    // Everything the requirement names, per event:
    assert.equal(a.at, '2026-11-08T11:00:00.000Z')
    assert.equal(a.grade, GRADES.GOOD)
    assert.equal(a.paramsVersion, version)
    assert.equal(a.stateBefore.reviews, 0)
    assert.equal(a.stateAfter.reviews, 1)
    assert.equal(b.stateBefore.reviews, 1)
    assert.equal(b.stateBefore.lastReviewAt, first.state.lastReviewAt)
    assert.equal(b.paramsVersion, version)
    assert.equal(second.state.reviews, 2)

    // Append-only is enforced by the database itself, not only by this module.
    assert.throws(() => db.prepare('UPDATE review_log SET grade = 4 WHERE id = ?').run(a.id), /append-only/)
    assert.throws(() => db.prepare('DELETE FROM review_log').run(), /append-only/)
    // ...and the module offers no way to rewrite an event either.
    const module = await import('../src/review-log.js')
    assert.equal(module.updateReview, undefined)
    assert.equal(module.deleteReview, undefined)

    // Invalid writes are refused before they touch the ledger.
    assert.throws(() => recordGrade(db, { noteId: 'ghost', grade: GRADES.GOOD, at: '2026-11-08T11:00:00.000Z' }), /没有这张笔记/)
    assert.throws(() => recordGrade(db, { noteId: 'n1', grade: 5, at: '2026-11-08T11:00:00.000Z' }), /评分必须是 1–4/)
    assert.equal(listReviewLog(db).length, 2)
  })
})

test('permanent note deletion removes its grades and corrections while other notes retain their history', async () => {
  await withDb(async ({ db }) => {
    ensureDefaultParams(db)
    const first = recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-08T11:00:00.000Z' })
    recordCorrection(db, { eventId: first.event.id, grade: GRADES.AGAIN })
    recordGrade(db, { noteId: 'n2', grade: GRADES.GOOD, at: '2026-11-08T12:00:00.000Z' })
    const other = listReviewLog(db, { noteId: 'n2' })
    assert.equal(listReviewLog(db).length, 3)
    db.prepare('DELETE FROM notes WHERE id = ?').run('n1')
    assert.deepEqual(listReviewLog(db), other)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM review_state WHERE note_id = ?').get('n1').n, 0)
  })
})

test('parameter versions are rows: one version in force, JSON and created time queryable', async () => {
  await withDb(async ({ db }) => {
    const active = ensureDefaultParams(db, { now: '2026-11-08T10:00:00.000Z' })
    assert.equal(active, DEFAULT_PARAMS_VERSION)
    assert.equal(currentVersion(db), DEFAULT_PARAMS_VERSION)

    const stored = getParams(db, DEFAULT_PARAMS_VERSION)
    assert.deepEqual(stored.params, sanitizeParams(DEFAULT_PARAMS))
    assert.equal(stored.createdAt, '2026-11-08T10:00:00.000Z')

    const second = registerParams(db, { version: 'v2', params: variantParams(), label: '更严的方向', now: '2026-11-08T12:00:00.000Z' })
    assert.equal(second.version, 'v2')
    assert.equal(listParams(db).length, 2)
    // Registering the same version twice with different content is a conflict.
    assert.throws(() => registerParams(db, { version: 'v2', params: DEFAULT_PARAMS }), /版本号是身份/)
    // ...and with identical content it is a no-op, not a duplicate row.
    registerParams(db, { version: 'v2', params: variantParams() })
    assert.equal(listParams(db).length, 2)

    // Each note's row says which version produced it.
    recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-08T13:00:00.000Z' })
    assert.equal(readStates(db).get('n1').paramsVersion, DEFAULT_PARAMS_VERSION)
  })
})

test('replay is pure: identical input twice gives identical output, and it never reads a clock', () => {
  const params = sanitizeParams(DEFAULT_PARAMS)
  const events = [
    { id: 1, noteId: 'n1', at: '2026-11-08T11:00:00.000Z', grade: GRADES.GOOD },
    { id: 2, noteId: 'n2', at: '2026-11-08T12:00:00.000Z', grade: GRADES.HARD },
    { id: 3, noteId: 'n1', at: '2026-11-14T11:00:00.000Z', grade: GRADES.AGAIN },
    { id: 4, noteId: 'n1', at: '2026-11-15T11:00:00.000Z', grade: GRADES.GOOD },
  ]
  const notes = ['n1', 'n2']
  const a = replay({ notes, events, params, paramsVersion: 'v1' })
  const b = replay({ notes, events, params, paramsVersion: 'v1' })
  assert.deepEqual([...a.entries()], [...b.entries()])

  // Input order does not matter: the function sorts by (at, id) itself.
  const shuffled = [events[2], events[0], events[3], events[1]]
  const c = replay({ notes, events: shuffled, params, paramsVersion: 'v1' })
  assert.deepEqual([...a.entries()], [...c.entries()])

  // No clock inside: the module must not contain Date.now()/new Date() with no
  // argument, and every `due` derives from an event's own `at`.
  // Strip comments first: the module's own prose mentions `Date.now()` when it
  // explains why the function takes `at` instead of reading the clock.
  const source = fs.readFileSync(path.join(HERE, '..', 'src', 'fsrs.js'), 'utf8')
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  assert.doesNotMatch(code, /Date\.now\(\s*\)/)
  assert.doesNotMatch(code, /new Date\(\s*\)/)
  const state = a.get('n1')
  assert.equal(state.lastReviewAt, '2026-11-15T11:00:00.000Z')
  // Steps follow grade/state, never total review count.
  assert.equal(state.due, '2026-11-15T11:10:00.000Z')
  assert.equal(state.learningStep, 1)
  assert.equal(state.goodCount, 1)

  // Sanity on the curve itself: stability grows on recall, drops on a lapse.
  const p = sanitizeParams({ ...DEFAULT_PARAMS, learningSteps: [] })
  const fresh = scheduleNext({ state: { ...replay({ notes: ['x'], events: [], params: p }).get('x') }, grade: GRADES.GOOD, elapsedDays: 0, at: '2026-11-08T11:00:00.000Z', params: p })
  const later = scheduleNext({ state: fresh.state, grade: GRADES.GOOD, elapsedDays: 4, at: '2026-11-12T11:00:00.000Z', params: p })
  assert.ok(later.state.stability > fresh.state.stability)
  const lapse = scheduleNext({ state: later.state, grade: GRADES.AGAIN, elapsedDays: 2, at: '2026-11-14T11:00:00.000Z', params: p })
  assert.ok(lapse.state.stability < later.state.stability)
  assert.equal(lapse.state.lapses, 1)
  assert.ok(retrievability(10, 0) > retrievability(10, 30), 'retrievability must decay with time')
})

test('switching parameters writes every row in one transaction and stamps the version', async () => {
  await withDb(async ({ db }) => {
    ensureDefaultParams(db, { now: '2026-11-08T10:00:00.000Z' })
    // 先走完两步学习并追加FSRS复习，检查保持率差异；
    // 否则两个版本的下次到期都是阶梯值，比较不出参数差异。
    for (const at of ['2026-11-08T11:00:00.000Z', '2026-11-08T11:10:00.000Z', '2026-11-08T14:10:00.000Z', '2026-11-09T14:10:00.000Z', '2026-11-12T14:10:00.000Z']) {
      recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at })
    }
    for (const at of ['2026-11-08T11:30:00.000Z', '2026-11-08T11:40:00.000Z', '2026-11-08T14:40:00.000Z', '2026-11-09T14:40:00.000Z', '2026-11-12T14:40:00.000Z']) {
      recordGrade(db, { noteId: 'n2', grade: GRADES.EASY, at })
    }
    registerParams(db, { version: 'v2', params: variantParams(), now: '2026-11-08T12:00:00.000Z' })

    const before = readStates(db)
    const activation = activateParams(db, 'v2', { now: '2026-11-08T12:30:00.000Z' })
    assert.equal(activation.version, 'v2')
    assert.equal(activation.notes, 2)
    assert.equal(currentVersion(db), 'v2')

    const after = readStates(db)
    for (const noteId of ['n1', 'n2']) {
      assert.equal(after.get(noteId).paramsVersion, 'v2', `${noteId} must record which version produced it`)
      assert.notEqual(after.get(noteId).due, before.get(noteId).due, `${noteId} interval should differ under v2`)
    }
    // The ledger is untouched by a parameter switch: history is not rewritten.
    assert.equal(listReviewLog(db).length, 10)
    assert.equal(listReviewLog(db)[0].paramsVersion, DEFAULT_PARAMS_VERSION)
  })
})

test('a failed switch leaves nothing half-written (atomicity)', async () => {
  await withDb(async ({ db }) => {
    ensureDefaultParams(db, { now: '2026-11-08T10:00:00.000Z' })
    recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-08T11:00:00.000Z' })
    recordGrade(db, { noteId: 'n2', grade: GRADES.GOOD, at: '2026-11-08T11:00:00.000Z' })
    registerParams(db, { version: 'v2', params: variantParams(), now: '2026-11-08T12:00:00.000Z' })
    const before = readStates(db)

    // Make the second row's write fail *inside* the transaction: if the switch
    // were not atomic, n1 would already be on v2 when n2 aborts.
    db.exec(`CREATE TRIGGER boom BEFORE UPDATE ON review_state WHEN NEW.note_id = 'n2'
             BEGIN SELECT RAISE(ABORT, 'boom'); END`)
    assert.throws(() => activateParams(db, 'v2', { now: '2026-11-08T12:30:00.000Z' }), /boom/)
    db.exec('DROP TRIGGER boom')

    const after = readStates(db)
    for (const noteId of ['n1', 'n2']) {
      assert.deepEqual(after.get(noteId), before.get(noteId), `${noteId} must be untouched after a rolled-back switch`)
    }
    assert.equal(currentVersion(db), DEFAULT_PARAMS_VERSION, 'the active version must not move either')
  })
})

test('rollback is "switch back and replay": state comes back field for field, no snapshot', async () => {
  await withDb(async ({ db }) => {
    ensureDefaultParams(db, { now: '2026-11-08T10:00:00.000Z' })
    recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-08T11:00:00.000Z' })
    recordGrade(db, { noteId: 'n2', grade: GRADES.HARD, at: '2026-11-08T11:00:00.000Z' })
    recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-13T11:00:00.000Z' })
    const original = readStates(db)

    registerParams(db, { version: 'v2', params: variantParams(1.8), now: '2026-11-08T12:00:00.000Z' })
    activateParams(db, 'v2', { now: '2026-11-08T12:10:00.000Z' })
    const switched = readStates(db)
    assert.notDeepEqual(switched.get('n1'), original.get('n1'))

    // Rolling back means activating the old version again — replay does the work.
    activateParams(db, DEFAULT_PARAMS_VERSION, { now: '2026-11-08T12:20:00.000Z' })
    const rolledBack = readStates(db)
    for (const noteId of ['n1', 'n2', 'n3']) {
      assert.ok(
        statesEqual(original.get(noteId), rolledBack.get(noteId)),
        `${noteId} must return field for field:\n${JSON.stringify(original.get(noteId))}\n${JSON.stringify(rolledBack.get(noteId))}`,
      )
    }

    // Nothing in the schema exists to store a schedule snapshot.
    const tables = Object.keys(SCHEMA_TABLES)
    assert.deepEqual(tables.filter((name) => /snapshot|history_state|state_copy/i.test(name)), [])
    // And replayUnder is the same answer as what was written. `readStates` is a
    // projection of the row (which does not store the last review instant);
    // replay knows it from the ledger, so that one field is excluded on purpose.
    const replayed = replayUnder(db, DEFAULT_PARAMS_VERSION)
    assert.ok(statesEqual(original.get('n1'), { ...replayed.get('n1'), lastReviewAt: null }))
  })
})

test('the day has no throttle: 到期多少列多少（t74 删掉了上限/连错减半/按日去重等规则）', () => {
  // ① 不设每日上限：40 张到期就列 40 张（旧代码会只给 15）。
  const many = planDay({ dueNotes: Array.from({ length: 40 }, (_, i) => `n${i}`) })
  assert.equal(many.notes.length, 40)
  assert.equal(many.total, 40)
  assert.equal(many.truncated, false)
  assert.equal(many.limit, null, '没有默认上限')

  // ② 只有当调用方显式给 limit 才会少给，而且如实报 truncated。
  const asked = planDay({ dueNotes: Array.from({ length: 40 }, (_, i) => `n${i}`), limit: 7 })
  assert.equal(asked.notes.length, 7)
  assert.equal(asked.total, 40)
  assert.equal(asked.truncated, true)
  assert.match(asked.reason, /limit=7/)

  // ③ 每次响应内部去重；日内再次到期仍须出现（用户2026-11-15要求）。
  const day = planDay({ dueNotes: ['a', 'b', 'c', 'a'] })
  assert.deepEqual(day.notes, ['a', 'b', 'c'])
  assert.equal(day.total, 3)

  // ④ 连错不再影响今天列多少：没有 throttled 这个概念了。
  const stressed = planDay({ dueNotes: ['a', 'b', 'c', 'd'], consecutiveLapses: 5 })
  assert.equal(stressed.notes.length, 4)
  assert.equal('throttled' in stressed, false, '连错减半已删')

  // ⑤ 未完成的顺延就是顺延，没有上限、也没有翻倍的说法。
  const carry = carryOver({ unfinished: ['a', 'b', 'c'] })
  assert.deepEqual(carry.carried, ['a', 'b', 'c'])
  assert.equal('limit' in carry, false, '顺延不再带一个"明天上限"')
  assert.equal('doubled' in carry, false)
  assert.match(carry.note, /不设上限/)

  // The day boundary is an input, not a clock read.
  assert.equal(dayOf('2026-11-08T23:30:00.000Z'), '2026-11-08')
  assert.throws(() => dayOf('not-a-date'), /不是有效时间/)
})

test('a review event records the state *before* it, so changing params explains rather than rewrites', async () => {
  await withDb(async ({ db }) => {
    ensureDefaultParams(db)
    recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-08T11:00:00.000Z' })
    const second = recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-15T11:00:00.000Z' })
    const log = listReviewLog(db)
    const last = log[log.length - 1]
    // The ledger's "before" is the state the previous grade left behind.
    assert.deepEqual(last.stateBefore.due, log[0].stateAfter.due)
    assert.equal(last.stateBefore.stability, log[0].stateAfter.stability)
    assert.equal(last.stateAfter.due, second.state.due)
    // Appending refuses a malformed timestamp instead of guessing one.
    assert.throws(
      () => appendReview(db, {
        noteId: 'n1',
        grade: GRADES.GOOD,
        at: 'yesterday',
        paramsVersion: null,
        stateBefore: {},
        stateAfter: {},
      }),
      /有效 ISO 时间/,
    )
    assert.throws(() => recordGrade(db, { noteId: 'n1', grade: GRADES.GOOD, at: '2026-11-08T11:00:00.000Z', paramsVersion: 'nope' }), ReviewLogError)
  })
})

test('upgrading a v12 default rebuilds FSRS-7 memory and native due dates without editing history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-fsrs-upgrade-'))
  const file = path.join(dir, 'notes.db')
  let db = openDatabase(file)
  try {
    const legacy = 'fsrs-4.5-default'
    registerParams(db, { version: legacy, params: {
      requestRetention: 0.9, maximumInterval: 36500,
      w: [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474,
        0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755],
    } })
    activateParams(db, legacy)
    insertNote(db, { id: 'learned', title: 'Reviewed' })
    insertNote(db, { id: 'new', title: 'Upcoming', due: '2026-11-16T00:00:00Z' })
    // Pre-v16 notes had no learning state: seed the old FSRS path.
    db.exec('UPDATE review_state SET learning_step=-1')
    recordGrade(db, { noteId: 'learned', grade: GRADES.GOOD, at: '2026-11-10T11:00:00.000Z' })
    const ledger = listReviewLog(db)
    if (db.prepare('PRAGMA table_info(review_state)').all().some(row => row.name === 'stability_fast')) {
      db.exec('ALTER TABLE review_state DROP COLUMN stability_fast')
    }
    db.exec('PRAGMA user_version = 12')
    db.close()
    db = openDatabase(file)
    assert.equal(currentVersion(db), 'fsrs-7-default')
    assert.equal(getParams(db, 'fsrs-7-default').params.w.length, 34)
    const learned = readStates(db).get('learned')
    assert.equal(learned.stability, 3.9221)
    assert.equal(learned.stabilityFast, 3.13768)
    assert.equal(learned.due, replayUnder(db, 'fsrs-7-default').get('learned').due)
    assert.equal(readStates(db).get('new').due, '2026-11-16T00:00:00Z')
    assert.deepEqual(listReviewLog(db), ledger)
    const next = recordGrade(db, { noteId: 'learned', grade: GRADES.HARD, at: '2026-11-18T13:00:00.000Z' })
    assert.equal(next.state.paramsVersion, 'fsrs-7-default')
    assert.equal(next.state.stabilityFast, replayUnder(db, 'fsrs-7-default').get('learned').stabilityFast)
    const corrected = recordCorrection(db, { eventId: ledger[0].id, grade: GRADES.EASY })
    assert.equal(corrected.state.paramsVersion, 'fsrs-7-default')
    assert.equal(corrected.state.lastReviewAt, next.state.lastReviewAt)
    assert.equal(corrected.state.stabilityFast, replayUnder(db, 'fsrs-7-default').get('learned').stabilityFast)
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
