import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase, insertNote } from '../src/db.js'
import { createQuizStartTool } from '../src/tools/quiz-start.js'
import { createReviewRecordTool } from '../src/tools/review-record.js'
import { createReviewQueueTool } from '../src/tools/review-queue.js'
import { applyParams, recordGrade } from '../src/review-log.js'
import { DEFAULT_PARAMS } from '../src/fsrs.js'

const AT = '2026-11-17T08:00:00.000Z'
function setup(t) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  insertNote(db, { id: 'synthetic', title: '合成测试', body: '波长是相邻同相位点的距离。', now: AT })
  return { db, quiz: createQuizStartTool({ db, now: () => AT }) }
}
const rendered = (tool, args, value) => tool.output.render(args, value).map(block => block.text ?? '').join('\n')

test('chat practice context carries all four live due times without writing a review or parameter row', async t => {
  const { db, quiz } = setup(t)
  const before = ['review_log', 'fsrs_params', 'quiz_sets'].map(table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n)
  const args = { noteId: 'synthetic' }
  const result = await quiz.execute(args)
  assert.equal(result.ratingPreview.learningStep, 0)
  assert.deepEqual(result.ratingPreview.options.map(x => x.grade), [1, 2, 3, 4])
  assert.equal(result.ratingPreview.options[0].due, '2026-11-17T08:01:00.000Z')
  assert.equal(result.ratingPreview.options[1].due, '2026-11-17T08:05:30.000Z')
  assert.equal(result.ratingPreview.options[2].due, '2026-11-17T08:10:00.000Z')
  const text = rendered(quiz, args, result)
  for (const option of result.ratingPreview.options) assert.ok(text.includes(option.due))
  assert.equal('basis' in result.ratingPreview, false, 'the model only receives scheduling fields')
  assert.deepEqual(['review_log', 'fsrs_params', 'quiz_sets'].map(table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n), before)
})

test('chat practice refreshes previews after grades and parameter changes, including when saving authored questions', async t => {
  const { db, quiz } = setup(t)
  recordGrade(db, { noteId: 'synthetic', grade: 3, at: AT })
  const second = await quiz.execute({ noteId: 'synthetic' })
  assert.equal(second.ratingPreview.learningStep, 1)
  assert.equal(second.ratingPreview.options[2].graduating, true)
  applyParams(db, { ...DEFAULT_PARAMS, learningSteps: ['2m', '30m'] })
  const args = { noteId: 'synthetic', questions: [{ kind: '定义', prompt: '什么是波长？', answer: '相邻同相位点的距离。' }] }
  const saved = await quiz.execute(args)
  assert.equal(saved.ratingPreview.options[1].due, '2026-11-17T08:30:00.000Z')
  for (const option of saved.ratingPreview.options) assert.ok(rendered(quiz, args, saved).includes(option.due))
  assert.equal(db.prepare('SELECT count(*) AS n FROM review_log').get().n, 1, 'saving questions never grades')
})

test('chat grade result renders the human next time as well as the exact stored due, also after a correction', async t => {
  const { db } = setup(t)
  const record = createReviewRecordTool({ db, now: () => AT })
  const first = await record.execute({ noteId: 'synthetic', grade: 3, confirmed: true })
  const fixed = await record.execute({ noteId: 'synthetic', grade: 2, confirmed: true, corrects: first.eventId })
  for (const result of [first, fixed]) {
    const text = rendered(record, {}, result)
    assert.ok(text.includes(result.nextDueText), 'the rendered tool result must carry the readable time')
    assert.ok(text.includes(result.nextDue), 'exact host timestamp remains available')
    assert.ok(text.includes(result.message), 'the model sees the complete scheduling acknowledgement')
  }
  assert.equal(fixed.nextDue, db.prepare("SELECT due FROM review_state WHERE note_id='synthetic'").get().due)
})

test('an unavailable schedule preview is explicit and does not prevent reading practice material', async t => {
  const { db, quiz } = setup(t)
  // A legacy row with incomplete FSRS-7 memory can still supply its note.
  db.exec("UPDATE review_state SET learning_step=-1, reviews=1, stability=2, stability_fast=0 WHERE note_id='synthetic'")
  const result = await quiz.execute({ noteId: 'synthetic' })
  assert.equal(result.note.id, 'synthetic')
  assert.equal(result.ratingPreview, null)
  assert.equal(result.ratingPreviewError.code, 'missing-fast-stability')
  assert.ok(rendered(quiz, {}, result).includes(result.ratingPreviewError.message))
  assert.equal(db.prepare('SELECT count(*) AS n FROM review_log').get().n, 0)
})

test('the model-facing queue presents the short learning delay down to seconds', async t => {
  const { db } = setup(t)
  const queue = createReviewQueueTool({ db, now: () => AT })
  const args = { noteId: 'synthetic' }
  const result = await queue.execute(args)
  const hard = result.ratingPreview.options.find(option => option.grade === 2)
  const line = rendered(queue, args, result).split('\n').find(line => line.startsWith(hard.label))
  assert.ok(line.includes('5 分钟 30 秒后'))
  assert.ok(line.includes(hard.due))
  assert.equal(db.prepare('SELECT count(*) AS n FROM review_log').get().n, 0)
})
