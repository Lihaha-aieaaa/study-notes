import assert from 'node:assert/strict'
import test from 'node:test'
import { openDatabase, insertNote } from '../src/db.js'
import { recordGrade } from '../src/review-log.js'
import { createQuizStartTool } from '../src/tools/quiz-start.js'
import { createReviewRecordTool } from '../src/tools/review-record.js'

const AT = '2026-11-17T09:00:00.000Z'

test('all four conversation previews match confirmed grades at the same host time across all stages', async () => {
  for (const stage of [0, 1, -1]) {
    for (const grade of [1, 2, 3, 4]) {
      const db = openDatabase(':memory:')
      try {
        insertNote(db, { id: 'n', title: 'Synthetic', now: AT })
        if (stage !== 0) recordGrade(db, { noteId: 'n', grade: stage === 1 ? 3 : 4, at: AT })
        const deps = { db, now: () => AT }
        const before = db.prepare('SELECT count(*) AS n FROM review_log').get().n
        const { ratingPreview } = await createQuizStartTool(deps).execute({ noteId: 'n' })
        assert.equal(ratingPreview.learningStep, stage)
        assert.equal(ratingPreview.options.length, 4)
        assert.equal(db.prepare('SELECT count(*) AS n FROM review_log').get().n, before)
        const result = await createReviewRecordTool(deps).execute({ noteId: 'n', grade, confirmed: true })
        assert.equal(result.verified, true)
        assert.equal(result.nextDue, ratingPreview.options.find(option => option.grade === grade).due)
        assert.equal(result.nextDue, db.prepare("SELECT due FROM review_state WHERE note_id='n'").get().due)
      } finally {
        db.close()
      }
    }
  }
})

test('a later confirmation reports the time actually saved, without reusing the earlier preview clock', async () => {
  const db = openDatabase(':memory:')
  try {
    insertNote(db, { id: 'n', title: 'Synthetic', now: AT })
    const { ratingPreview } = await createQuizStartTool({ db, now: () => AT }).execute({ noteId: 'n' })
    const record = createReviewRecordTool({ db, now: () => '2026-11-17T09:00:05.000Z' })
    const args = { noteId: 'n', grade: 3, confirmed: true }
    const result = await record.execute(args)
    assert.equal(ratingPreview.options[2].due, '2026-11-17T09:10:00.000Z')
    assert.equal(result.nextDue, '2026-11-17T09:10:05.000Z')
    assert.ok(record.output.render(args, result)[0].text.includes(result.nextDue))
  } finally {
    db.close()
  }
})
