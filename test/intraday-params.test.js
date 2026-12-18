import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SCHEMA_VERSION, insertNote, openDatabase } from '../src/db.js'
import { DEFAULT_PARAMS, DEFAULT_PARAMS_VERSION, replay, scheduleNext, initialState } from '../src/fsrs.js'
import { FSRS7Algorithm, FSRS7_MODEL_BOUNDS } from '../src/vendor/fsrs/fsrs7.js'
import { listReviewLog, readStates, replayUnder, registerParams, recordGrade } from '../src/review-log.js'
import { humanDueIn } from '../src/tools/review-queue.js'
import { createToolDefinitions } from '../src/tools/index.js'

const LEGACY = [0.9, 2.5, 6.5, 24, 5.2, 1.3, 0.9, 0.03, 1.6, 0.14, 1.05, 2.1, 0.08, 0.32, 1.6, 0.23, 2.9]
async function fixture(fn) {
  const db = openDatabase(':memory:')
  let now = '2026-11-15T08:00:00.000Z'
  insertNote(db, { id: 'n', title: '隔离练习', now })
  const tools = new Map(createToolDefinitions({ db, paths: {}, selections: {}, now: () => now }).map(t => [t.name, t]))
  const run = (name, args = {}) => tools.get(name).execute(args)
  const grade = (value, corrects) => run('study_review_record', { noteId: 'n', grade: value, confirmed: true, ...(corrects ? { corrects } : {}) })
  try { await fn({ db, run, grade, setNow: value => { now = value } }) } finally { db.close() }
}
const projection = state => ({ ...state, lastReviewAt: null })

test('FSRS7 retains official fractional-day intervals for all four grades', () => {
  // 关掉学习阶梯（learningSteps: []）才是在测 FSRS 本身；
  // 默认参数的学习状态机独立于FSRS记忆更新。
  const pureFsrs = { ...DEFAULT_PARAMS, learningSteps: [] }
  const model = new FSRS7Algorithm(DEFAULT_PARAMS.w, FSRS7_MODEL_BOUNDS)
  for (const grade of [1, 2, 3, 4]) {
    const memory = model.next_state(null, 0, grade)
    const raw = model.next_interval(memory, DEFAULT_PARAMS.requestRetention)
    const next = scheduleNext({ state: initialState(), grade, at: '2026-11-15T08:00:00.000Z', elapsedDays: 0, params: pureFsrs })
    assert.equal(next.intervalDays, Math.min(raw, DEFAULT_PARAMS.maximumInterval))
    if (grade === 1) assert.ok(next.intervalDays < 1 && next.intervalDays > 0)
  }
})

test('a note returns exactly when due, repeatedly within a day, and every review survives replay', async () => {
  await fixture(async ({ db, run, grade, setNow }) => {
    for (const value of [1, 2, 3]) {
      const recorded = await grade(value)
      assert.equal(recorded.verified, true)
      assert.equal((await run('study_review_queue')).notes.length, 0)
      setNow(new Date(Date.parse(recorded.nextDue) - 1).toISOString())
      assert.equal((await run('study_review_queue')).notes.length, 0)
      setNow(recorded.nextDue)
      assert.equal((await run('study_review_queue')).notes.length, 1)
    }
    const history = listReviewLog(db)
    assert.equal(history.length, 3)
    assert.equal(history[2].at.slice(0, 10), history[0].at.slice(0, 10))
    assert.deepEqual(projection(replayUnder(db, DEFAULT_PARAMS_VERSION).get('n')), readStates(db).get('n'))
    assert.equal(readStates(db).get('n').reviews, 3)
  })
})

test('apply is immediate, reuses every grade across 7 → 4.5 → 7, and propose stays read-only', async () => {
  await fixture(async ({ db, run, grade, setNow }) => {
    await grade(1)
    setNow('2026-11-15T08:10:00.000Z')
    await grade(3)
    const history = listReviewLog(db)
    const changed = await run('study_params', { action: 'apply', params: { requestRetention: 0.95 } })
    assert.equal(changed.action, 'apply')
    assert.equal(changed.wrote, true)
    assert.equal(changed.params.params.requestRetention, 0.95)
    assert.equal(changed.params.params.maximumInterval, DEFAULT_PARAMS.maximumInterval)
    const saved = readStates(db)
    const preview = await run('study_params', { action: 'propose', weights: LEGACY })
    assert.equal(preview.wrote, false)
    await run('study_params', { action: 'apply', weights: LEGACY })
    assert.equal(readStates(db).get('n').stabilityFast, 0)
    assert.equal(readStates(db).get('n').reviews, 2)
    const restored = await run('study_params', { action: 'apply', version: changed.activeVersion })
    assert.equal(restored.activeVersion, changed.activeVersion)
    assert.deepEqual(readStates(db), saved)
    assert.deepEqual(listReviewLog(db), history)
    const repeat = await run('study_params', { action: 'apply', params: { requestRetention: 0.95 } })
    assert.equal(repeat.activeVersion, changed.activeVersion, 'same values do not create duplicate parameter identities')
  })
})

test('correcting an earlier intraday review preserves later reviews, including correction chains and equal timestamps', async () => {
  await fixture(async ({ db, run, grade, setNow }) => {
    const first = await grade(1)
    await grade(2) // separate actual review, even at identical timestamp
    setNow('2026-11-15T08:20:00.000Z')
    await grade(3)
    await run('study_params', { action: 'apply', params: { requestRetention: 0.95 } })
    const fixed = await grade(2, first.eventId)
    assert.equal(fixed.verified, true)
    const fixedAgain = await grade(4, fixed.eventId)
    assert.equal(fixedAgain.verified, true)
    const active = await run('study_params')
    const expected = replay({ notes: ['n'], params: active.params.params, paramsVersion: active.activeVersion,
      events: [{ id: 1, noteId: 'n', grade: 4, at: '2026-11-15T08:00:00.000Z' },
        { id: 2, noteId: 'n', grade: 2, at: '2026-11-15T08:00:00.000Z' },
        { id: 3, noteId: 'n', grade: 3, at: '2026-11-15T08:20:00.000Z' }] }).get('n')
    assert.deepEqual(readStates(db).get('n'), projection(expected))
    assert.deepEqual(projection(replayUnder(db, active.activeVersion).get('n')), projection(expected))
    assert.equal(listReviewLog(db).length, 5)
  })
})

test('invalid/ambiguous apply and write failure leave parameters, schedules, and ledger untouched', async () => {
  await fixture(async ({ db, run, grade }) => {
    await grade(1)
    const snapshot = () => JSON.stringify(['fsrs_params', 'fsrs_active', 'review_state', 'review_log'].map(table => db.prepare(`SELECT * FROM ${table}`).all()))
    const before = snapshot()
    for (const args of [{ action: 'oops' }, { action: 'apply' },
      { action: 'apply', params: { requestRetention: 1 } },
      { action: 'apply', weights: [] }, { action: 'apply', params: { typo: 0.95 } },
      { action: 'apply', version: DEFAULT_PARAMS_VERSION, params: { requestRetention: 0.95 } }]) {
      await assert.rejects(run('study_params', args))
      assert.equal(snapshot(), before)
    }
    db.exec("CREATE TRIGGER fail_switch BEFORE UPDATE ON review_state BEGIN SELECT RAISE(ABORT, 'isolated write failure'); END")
    await assert.rejects(run('study_params', { action: 'apply', params: { requestRetention: 0.95 } }), /isolated write failure/)
    assert.equal(snapshot(), before)
  })
})

test('switching refuses incomplete history rather than resetting learned notes', async () => {
  await fixture(async ({ db, run }) => {
    registerParams(db, { version: 'legacy-test', params: { ...DEFAULT_PARAMS, w: LEGACY } })
    db.prepare('UPDATE review_state SET reviews=5, stability=10, difficulty=5 WHERE note_id=?').run('n')
    const before = readStates(db)
    await assert.rejects(run('study_params', { action: 'apply', version: 'legacy-test' }), /历史.*不完整/)
    assert.deepEqual(readStates(db), before)
  })
})

test('future intraday due text names the actual delay, including across midnight', () => {
  const now = '2026-11-15T23:59:50.000Z'
  assert.match(humanDueIn('2026-11-15T23:59:53.000Z', now, 'UTC').text, /3 秒后/)
  assert.match(humanDueIn('2026-11-16T00:09:50.000Z', now, 'UTC').text, /10 分钟后/)
  assert.match(humanDueIn('2026-11-16T01:59:50.000Z', now, 'UTC').text, /2 小时后/)
})

test('v14 data upgrade repairs daily-collapsed state once, preserves original events and notes without history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-intraday-'))
  const file = path.join(dir, 'isolated.db')
  let db = openDatabase(file)
  try {
    for (const id of ['n', 'old', 'new']) insertNote(db, { id, title: id })
    // Simulate pre-v16 FSRS states, not newly created v16 learners.
    db.exec('UPDATE review_state SET learning_step=-1')
    recordGrade(db, { noteId: 'n', grade: 1, at: '2026-11-15T08:00:00.000Z' })
    recordGrade(db, { noteId: 'n', grade: 2, at: '2026-11-15T08:01:00.000Z' })
    const expected = readStates(db).get('n')
    const events = listReviewLog(db)
    db.exec("UPDATE review_state SET reviews=1, due='2026-11-16T08:01:00.000Z' WHERE note_id='n'")
    db.exec("UPDATE review_state SET reviews=5, stability=7, due='2026-12-15T08:00:00.000Z' WHERE note_id='old'")
    const missing = readStates(db).get('old')
    db.exec('PRAGMA user_version=14')
    db.close(); db = openDatabase(file)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
    assert.deepEqual(readStates(db).get('n'), expected)
    assert.deepEqual(listReviewLog(db), events)
    assert.deepEqual(readStates(db).get('old'), missing)
    assert.equal(readStates(db).get('new').reviews, 0)
    const once = readStates(db)
    db.close(); db = openDatabase(file)
    assert.deepEqual(readStates(db), once)
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('propose with current values reports no change and preserves new-note dates when applied', async () => {
  await fixture(async ({ db, run, grade }) => {
    await grade(1)
    insertNote(db, { id: 'later', title: '尚未复习', due: '2026-12-15T08:00:00.000Z' })
    const before = readStates(db)
    const preview = await run('study_params', { action: 'propose' })
    assert.equal(preview.proposal.changedCount, 0)
    await run('study_params', { action: 'apply', params: { requestRetention: 0.9 } })
    assert.deepEqual(readStates(db), before)
  })
})

test('学习阶梯可自定义，并且随参数版本切换', async () => {
  await fixture(async ({ db, run, grade, setNow }) => {
    // Anki默认1m→10m：首次Good进入下一步。
    setNow('2026-11-17T08:00:00.000Z')
    const first = await grade(3)
    assert.equal(first.verified, true)
    const due1 = db.prepare('SELECT due FROM review_state WHERE note_id = ?').get('n').due
    assert.equal(due1, '2026-11-17T08:10:00.000Z', '第一次评 3 分应排到 10 分钟后')

    // 改成5分钟→2小时；首次Good进入2小时，Again才回5分钟。
    const applied = await run('study_params', {
      action: 'apply',
      params: { learningSteps: ['5m', 2 / 24] },
    })
    assert.equal(applied.ok, true)
    assert.match(applied.message, /学习阶梯 5m → 2h/)

    setNow('2026-11-18T08:00:00.000Z')
    const fresh = await run('study_note_create', { knowledgePoint: '阶梯测试卡', body: '正文' })
    assert.equal(fresh.ok, true)
    const noteId = fresh.noteId ?? fresh.note?.id ?? fresh.id
    await run('study_review_record', { noteId, grade: 3, confirmed: true })
    const due2 = db.prepare('SELECT due FROM review_state WHERE note_id = ?').get(noteId).due
    assert.equal(due2, '2026-11-18T10:00:00.000Z', 'Good进入自定义第二步2小时')
    await run('study_review_record', { noteId, grade: 1, confirmed: true })
    const reset = db.prepare('SELECT * FROM review_state WHERE note_id=?').get(noteId)
    assert.equal(reset.due, '2026-11-18T08:05:00.000Z')
    assert.equal(reset.learning_step, 0)
    assert.equal(reset.good_count, 0)
  })
})
