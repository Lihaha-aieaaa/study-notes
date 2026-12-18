import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_PARAMS, initialState, scheduleNext, sanitizeParams, replay } from '../src/fsrs.js'
import { SCHEMA_VERSION, openDatabase, insertNote } from '../src/db.js'
import { recordGrade, readStates, replayUnder, ensureDefaultParams, currentVersion, applyParams, appendReview, recordCorrection } from '../src/review-log.js'
import { createReviewQueueTool } from '../src/tools/review-queue.js'
const AT = '2026-11-17T08:00:00.000Z'
const advance = (state, grade, at = AT, params = DEFAULT_PARAMS) => scheduleNext({ state, grade, at, elapsedDays: 0, params })
const memory = s => [s.stability, s.stabilityFast, s.difficulty]

test('Anki default: new step zero, Good waits ten minutes, next Good graduates with FSRS Good', () => {
  const initial=initialState()
  assert.equal(initial.learningStep,0);assert.equal(initial.goodCount,0)
  const one=advance(initial,3)
  assert.equal(one.intervalDays,10/1440);assert.equal(one.state.learningStep,1)
  assert.equal(one.state.goodCount,1);assert.deepEqual(memory(one.state),[0,0,0])
  const graduated=advance(one.state,3,one.state.due)
  const fsrs=advance({...initialState(),learningStep:-1},3,one.state.due)
  assert.equal(graduated.state.learningStep,-1);assert.equal(graduated.state.goodCount,2)
  assert.deepEqual(memory(graduated.state),memory(fsrs.state));assert.equal(graduated.state.due,fsrs.state.due)
  const hard=advance(initial,2)
  assert.equal(hard.intervalDays,5.5/1440);assert.equal(hard.state.learningStep,0)
})

test('Again resets both learning step and Good count; Hard holds both, including across midnight', () => {
  const one = advance(initialState(),3,'2026-11-17T23:59:00.000Z').state
  assert.equal(one.due,'2026-11-18T00:09:00.000Z')
  const hard = advance(one,2,one.due)
  assert.equal(hard.intervalDays,10/1440);assert.equal(hard.state.learningStep,1);assert.equal(hard.state.goodCount,1)
  const again = advance(hard.state,1,hard.state.due)
  assert.equal(again.intervalDays,1/1440);assert.equal(again.state.learningStep,0);assert.equal(again.state.goodCount,0)
  assert.deepEqual(memory(again.state),[0,0,0])
  let state = again.state
  for(let n=1;n<=2;n++){state=advance(state,3,state.due).state;assert.equal(state.learningStep,n===2?-1:n)}
})

test('Easy graduates immediately using FSRS Good, while graduated Easy remains FSRS Easy', () => {
  const next = advance(initialState(),4)
  const good = advance({...initialState(),learningStep:-1},3)
  const easy = advance({...initialState(),learningStep:-1},4)
  assert.equal(next.state.learningStep,-1);assert.equal(next.state.lastGrade,3)
  assert.deepEqual(memory(next.state),memory(good.state));assert.equal(next.state.due,good.state.due)
  assert.notDeepEqual(memory(next.state),memory(easy.state))
})

test('editable Anki steps accept durations/days and preserve existing arrays', () => {
  const p=sanitizeParams({...DEFAULT_PARAMS,learningSteps:['10m','30m','12h']})
  assert.deepEqual(p.learningSteps,[10/1440,30/1440,.5])
  const one=advance(initialState(),3,AT,p)
  assert.equal(one.intervalDays,30/1440)
  const two=advance(one.state,3,one.state.due,p)
  assert.equal(two.intervalDays,.5)
  assert.equal(advance(two.state,3,two.state.due,p).state.learningStep,-1)
  assert.equal(advance(initialState(),2,AT,p).intervalDays,20/1440)
  for(const learningSteps of [[0],['5d'],[-1],['oops'],'10m'])assert.throws(()=>sanitizeParams({...DEFAULT_PARAMS,learningSteps}))
  const single=sanitizeParams({...DEFAULT_PARAMS,learningSteps:['10m']})
  assert.equal(advance(initialState(),2,AT,single).intervalDays,15/1440)
  assert.equal(advance(initialState(),3,AT,single).state.learningStep,-1)
})

test('learning survives replay, corrections and algorithm/parameter switches without changing the ledger', () => {
  const db=openDatabase(':memory:')
  try {
    insertNote(db,{id:'n',title:'Synthetic',now:AT});ensureDefaultParams(db)
    recordGrade(db,{noteId:'n',grade:3,at:AT})
    recordGrade(db,{noteId:'n',grade:2,at:'2026-11-17T20:00:00.000Z'})
    const version=currentVersion(db), before=readStates(db).get('n')
    assert.equal(before.learningStep,1);assert.equal(before.goodCount,1)
    assert.deepEqual({...replayUnder(db,version).get('n'),lastReviewAt:null},before)
    const ledger=db.prepare('SELECT * FROM review_log').all()
    applyParams(db,{...DEFAULT_PARAMS,learningSteps:['5m','6h']})
    assert.equal(readStates(db).get('n').goodCount,1)
    applyParams(db,DEFAULT_PARAMS)
    assert.deepEqual(readStates(db).get('n'),before)
    assert.deepEqual(db.prepare('SELECT * FROM review_log').all(),ledger)
  } finally {db.close()}
})

test('a learning Again reappears at exactly one minute on the same day', async () => {
  const db=openDatabase(':memory:');let now=AT
  try {
    insertNote(db,{id:'n',title:'Synthetic',now})
    recordGrade(db,{noteId:'n',grade:1,at:now})
    const queue=createReviewQueueTool({db,now:()=>now})
    now='2026-11-17T08:00:59.999Z';assert.equal((await queue.execute({})).notes.length,0)
    now='2026-11-17T08:01:00.000Z';assert.equal((await queue.execute({})).notes.length,1)
  } finally {db.close()}
})

test('v15 migration backs up db/WAL/SHM, preserves old schedules and marks every old row graduated', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sn-learning-v16-'));const file=path.join(dir,'notes.db')
  let db=openDatabase(file)
  try {
    insertNote(db,{id:'old',title:'old',now:AT});insertNote(db,{id:'unseen',title:'old unseen',now:AT})
    ensureDefaultParams(db)
    db.exec("UPDATE review_state SET stability=2,stability_fast=1,difficulty=4,reviews=4,due='2026-12-01T00:00:00.000Z' WHERE note_id='old'")
    if(db.prepare('PRAGMA table_info(review_state)').all().some(c=>c.name==='learning_step'))db.exec('ALTER TABLE review_state DROP COLUMN learning_step; ALTER TABLE review_state DROP COLUMN good_count')
    db.exec('PRAGMA user_version=15')
    db.prepare('UPDATE fsrs_params SET params=?').run(JSON.stringify({requestRetention:.9,maximumInterval:36500,w:DEFAULT_PARAMS.w,learningSteps:[10/1440,3/24,12/24,58/24]}))
    const before=db.prepare('SELECT * FROM review_state ORDER BY note_id').all()
    db.close();db=null
    db=openDatabase(file)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION)
    const rows=db.prepare('SELECT * FROM review_state ORDER BY note_id').all()
    rows.forEach((r,i)=>{assert.equal(r.learning_step,-1);assert.equal(r.good_count,0);const {learning_step,good_count,...rest}=r;assert.deepEqual(rest,{...before[i]})})
    const backup=fs.readdirSync(dir).find(n=>n.includes('.bak-')&&!n.endsWith('-wal')&&!n.endsWith('-shm'))
    assert.ok(backup);assert.ok(fs.existsSync(path.join(dir,backup+'-wal')));assert.ok(fs.existsSync(path.join(dir,backup+'-shm')))
    const old=new DatabaseSync(path.join(dir,backup),{readOnly:true})
    assert.equal(old.prepare('PRAGMA user_version').get().user_version,15)
    assert.deepEqual(old.prepare('SELECT * FROM review_state ORDER BY note_id').all(),before);old.close()
    insertNote(db,{id:'new',title:'new',now:AT})
    assert.equal(readStates(db).get('new').learningStep,0)
    const params=JSON.parse(db.prepare('SELECT params FROM fsrs_params LIMIT 1').get().params)
    assert.deepEqual(params.learningSteps,sanitizeParams(DEFAULT_PARAMS).learningSteps)
  } finally {db?.close();fs.rmSync(dir,{recursive:true,force:true})}
})


test('pre-v16 snapshots remain graduated through parameter switches and corrections', () => {
  const db = openDatabase(':memory:')
  try {
    insertNote(db, { id: 'old-ledger', title: 'Synthetic old ledger', now: AT })
    const version = ensureDefaultParams(db)
    const { learningStep, goodCount, ...legacyBefore } = initialState()
    const first = scheduleNext({ state: { ...legacyBefore, learningStep: -1 }, grade: 4,
      at: AT, elapsedDays: 0, params: DEFAULT_PARAMS, paramsVersion: version })
    const { learningStep: ignoredStep, goodCount: ignoredCount, ...legacyAfter } = first.state
    const event = appendReview(db, { noteId: 'old-ledger', grade: 4, at: AT, paramsVersion: version,
      stateBefore: legacyBefore, stateAfter: legacyAfter, elapsedDays: 0,
      scheduledDays: first.intervalDays, source: 'review' })
    db.exec("UPDATE review_state SET learning_step=-1 WHERE note_id='old-ledger'")
    applyParams(db, DEFAULT_PARAMS)
    let state = readStates(db).get('old-ledger')
    assert.equal(state.learningStep, -1)
    assert.deepEqual(memory(state), memory(first.state))
    assert.equal(state.lastGrade, 4, 'old Easy stays real FSRS Easy')
    const ledger = db.prepare('SELECT * FROM review_log').all()
    applyParams(db, { ...DEFAULT_PARAMS, learningSteps: ['1h', '12h', '2d'] })
    assert.equal(readStates(db).get('old-ledger').learningStep, -1)
    assert.equal(readStates(db).get('old-ledger').due, first.state.due)
    assert.deepEqual(db.prepare('SELECT * FROM review_log').all(), ledger)
    const corrected = recordCorrection(db, { eventId: event.id, grade: 2 })
    assert.equal(corrected.state.learningStep, -1)
    assert.equal(corrected.state.lastGrade, 2)
    assert.deepEqual(memory(corrected.state), memory(advance({ ...initialState(), learningStep: -1 }, 2).state))
  } finally { db.close() }
})

test('single-note queue exposes four due times even before due, without returning it as due', async () => {
  const db = openDatabase(':memory:')
  try {
    insertNote(db, { id: 'n', title: 'Synthetic', now: AT })
    recordGrade(db, { noteId: 'n', grade: 3, at: AT })
    const queue = createReviewQueueTool({ db, now: () => AT })
    const result = await queue.execute({ noteId: 'n' })
    assert.equal(result.notes.length, 0)
    assert.equal(result.ratingPreview.learningStep, 1)
    assert.equal(result.ratingPreview.options.length, 4)
    assert.equal(result.ratingPreview.options[1].due, '2026-11-17T08:10:00.000Z')
    assert.equal(result.ratingPreview.options[2].graduating, true)
  } finally { db.close() }
})
