/**
 * t68：评分「先确认再记」+「改分不删历史」。
 *
 * 用户 2026-11-08 15:32 指出的漏洞：只问一句「这次感觉如何」，用户可能先回
 * 「这次还好」，再补一句「但是……」——模型已经按第一句记了 good，就错了。
 *
 * 所以这里盯三件事：
 * 1. 没有显式确认（`confirmed: true`）时**一行都不写**；
 * 2. 更正**只追加**，旧行还在（行数 +1），replay 结果等于"只用更正后的评分"；
 * 3. 同一天的真实复习各算一次；更正仅替换指定评分。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { effectiveReviewEvents, replay } from '../src/fsrs.js'
import { listReviewLog, readStates, replayUnder, recordCorrection, recordGrade } from '../src/review-log.js'
import { createReviewRecordTool } from '../src/tools/review-record.js'

const NOW = '2026-11-08T10:00:00.000Z'
const IMPORT_DIR = import.meta.dirname

/**
 * @param {(ctx: { db: any, tool: any, now: () => string }) => void | Promise<void>} body
 */
async function withDb(body) {
  const db = openDatabase(':memory:')
  try {
    insertNote(db, { id: 'n1', title: '勾股定理', now: '2026-11-08T09:00:00.000Z' })
    const tool = createReviewRecordTool({ db, now: () => NOW })
    return await body({ db, tool })
  } finally {
    db.close()
  }
}

const rowCount = (db) => Number(db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n)

test('nothing is written without an explicit confirmation', async () => {
  await withDb(async ({ db, tool }) => {
    // 「还行」「但是……」这类描述不是评分：模型拿不到确认就不许落库。
    await assert.rejects(
      tool.execute({ noteId: 'n1', grade: 3 }),
      (error) => error.code === 'needs-confirmation' && /我记成 X，对吗/.test(error.message),
    )
    assert.equal(rowCount(db), 0, '没确认 → 一行都没有')
    assert.equal(db.prepare("SELECT reviews FROM review_state WHERE note_id = 'n1'").get().reviews, 0)

    const recorded = await tool.execute({ noteId: 'n1', grade: 3, confirmed: true })
    assert.equal(recorded.ok, true)
    assert.equal(recorded.verified, true)
    assert.equal(recorded.corrected, false)
    assert.equal(rowCount(db), 1)
  })
})

test('a correction appends — the old event stays, and the message says 已从 X 改为 Y', async () => {
  await withDb(async ({ db, tool }) => {
    const first = await tool.execute({ noteId: 'n1', grade: 3, confirmed: true })
    assert.equal(rowCount(db), 1)

    // 用户补了一句「其实是勉强」→ 更正那一条，不改旧行。
    const fixed = await tool.execute({ noteId: 'n1', grade: 2, confirmed: true, corrects: first.eventId })
    assert.equal(fixed.ok, true)
    assert.equal(fixed.corrected, true)
    assert.equal(fixed.corrects, first.eventId)
    assert.equal(fixed.previousGrade, 3)
    assert.equal(fixed.grade, 2)
    assert.equal(rowCount(db), 2, '行数 +1，不是改旧行')
    assert.match(fixed.message, /已从 会了 改为 勉强/)

    const events = listReviewLog(db, { noteId: 'n1' })
    assert.equal(events.length, 2)
    assert.equal(events[0].id, first.eventId)
    assert.equal(events[0].grade, 3, '旧事件原样保留')
    assert.equal(events[0].isCorrection, false)
    assert.equal(events[1].grade, 2)
    assert.equal(events[1].isCorrection, true)
    assert.equal(events[1].corrects, first.eventId)
    assert.equal(events[1].at, events[0].at, '同一次复习：更正经的是那一次，不是新增一次')
  })
})

test('after a correction the schedule equals "only the corrected grade was ever recorded"', async () => {
  await withDb(async ({ db, tool }) => {
    const first = await tool.execute({ noteId: 'n1', grade: 3, confirmed: true })
    const corrected = await tool.execute({ noteId: 'n1', grade: 1, confirmed: true, corrects: first.eventId })

    // 直接造一份"只有更正后评分"的库来对比。
    const reference = openDatabase(':memory:')
    try {
      insertNote(reference, { id: 'n1', title: '勾股定理', now: '2026-11-08T09:00:00.000Z' })
      recordGrade(reference, { noteId: 'n1', grade: 1, at: NOW })
      const live = readStates(db).get('n1')
      const expected = readStates(reference).get('n1')
      for (const field of ['stability', 'difficulty', 'due', 'lastGrade', 'reviews', 'lapses']) {
        assert.equal(live[field], expected[field], `${field} 应该与"只记更正后评分"一致`)
      }
      assert.equal(live.due, corrected.after.due)
    } finally {
      reference.close()
    }

    // replay 同样只认明确更正后的那条：不会因为同一天两条而把这次复习数成两次。
    const state = readStates(db).get('n1')
    assert.equal(state.reviews, 1, '一次复习只算一次')
  })
})

test('a correction against an unknown or stale event is refused', async () => {
  await withDb(async ({ db, tool }) => {
    const first = await tool.execute({ noteId: 'n1', grade: 3, confirmed: true })
    await assert.rejects(
      tool.execute({ noteId: 'n1', grade: 1, confirmed: true, corrects: 999 }),
      /没有这条复习事件：999/,
    )
    assert.equal(rowCount(db), 1, '失败的更正不留半条事件')

    // 更正可以连续发生（用户又改主意）：每次都追加，最后一条为准。
    const second = await tool.execute({ noteId: 'n1', grade: 2, confirmed: true, corrects: first.eventId })
    const third = await tool.execute({ noteId: 'n1', grade: 4, confirmed: true, corrects: second.eventId })
    assert.equal(rowCount(db), 3)
    assert.equal(third.message.includes('已从 勉强 改为 太简单'), true)
    assert.equal(readStates(db).get('n1').lastGrade, 3, '学习Easy毕业按FSRS Good记忆')
    assert.equal(readStates(db).get('n1').learningStep, -1)
    assert.equal(db.prepare('SELECT grade FROM review_log ORDER BY id DESC LIMIT 1').get().grade, 4, '原始选择仍保留Easy')
  })
})

test('same note, same day: every actual review survives replay', async () => {
  const events = [
    { id: 1, noteId: 'n1', at: '2026-11-08T10:00:00.000Z', grade: 3 },
    { id: 2, noteId: 'n1', at: '2026-11-08T10:05:00.000Z', grade: 2 },
    { id: 3, noteId: 'n1', at: '2026-11-09T10:00:00.000Z', grade: 4 },
  ]
  const collapsed = effectiveReviewEvents(events)
  assert.deepEqual(collapsed.map((event) => event.id), [1, 2, 3])
  // 第二天那条不会被前一天的折叠吃掉。
  assert.equal(collapsed.length, 3)

  await withDb(async ({ db, tool }) => {
    const first = await tool.execute({ noteId: 'n1', grade: 3, confirmed: true })
    // 同一天再记一次（用户又答了一遍）：真实复习各算一次。
    const second = await tool.execute({ noteId: 'n1', grade: 1, confirmed: true })
    assert.equal(rowCount(db), 2)
    const live = readStates(db).get('n1')
    assert.equal(live.lastGrade, 1, '以最后一条为准')
    assert.equal(live.reviews, 2, '这是两次真实复习（不是更正），计数两次')
    void first
    void second
  })
})

test('replay resolves explicit corrections and matches a correction-only ledger', async () => {
  await withDb(async ({ db, tool }) => {
    const first = await tool.execute({ noteId: 'n1', grade: 3, confirmed: true })
    await tool.execute({ noteId: 'n1', grade: 2, confirmed: true, corrects: first.eventId })
    // 同一天两次事件、一次复习：replay 的结果与"只记勉强"一致。
    const played = replayUnder(db, listReviewLog(db)[0].paramsVersion ?? undefined)
    assert.equal(played.get('n1').lastGrade, 2)
    assert.equal(played.get('n1').reviews, 1)
    // replay 是纯函数：同一批事件跑两遍结果一样。
    const events = listReviewLog(db)
    const params = { requestRetention: 0.9, maximumInterval: 36500, w: new Array(17).fill(0.4) }
    const a = replay({ notes: [{ noteId: 'n1', preset: 'quiz' }], events, params })
    const b = replay({ notes: [{ noteId: 'n1', preset: 'quiz' }], events, params })
    assert.deepEqual(a.get('n1'), b.get('n1'))
  })
})

test('the skill text carries the asking flow, and the wording lives in exactly one place', () => {
  const text = fs.readFileSync(path.join(IMPORT_DIR, '..', 'skills', 'quiz.v4.md'), 'utf8')
  // 语义锚点（2026-11-08 随 t78 改文案同步）：
  // 旧断言绑的是原句「会记进排期 / 只说一句，也可以接着说 / 我不会马上记」。
  // t78 按用户要求删掉「教用户怎么回」的话术，同时把「不马上记」写成了「默认先不写库」。
  // 这里换成等价的现句式，并**新增一条负向断言**（旧话术不得回潮）——强度不低于原来。
  assert.match(text, /默认先不写库/)
  assert.match(text, /confirmed: true/)
  // 旧话术只许作为"禁令引文"出现一次（不写"…这类话"），不许作为引导语出现两次以上。
  assert.match(text, /不要再教用户怎么回/)
  assert.equal((text.match(/只说一句，也可以接着说/g) ?? []).length, 1)
  // 先复述再落库 + 更正只说一次。
  assert.match(text, /我记成 \*\*会了\*\*，对吗/)
  assert.match(text, /已从 X 改为 Y/)
  // 对话框按钮卡、点击后才记录、侧边栏不加评分入口。
  assert.match(text, /4 个按钮的卡/)
  assert.match(text, /\[genui-action\]/)
  assert.match(text, /不在侧边栏加评分入口/)

  // 同一句文案只出现在一处：工具里的拒绝文案不复制 skill 的整段流程。
  const toolSource = fs.readFileSync(path.join(IMPORT_DIR, '..', 'src', 'tools', 'review-record.js'), 'utf8')
  assert.match(toolSource, /我记成 X，对吗/, '工具侧只给一句要点，指回 skill 看流程')
  assert.equal((toolSource.match(/我记成 X，对吗/g) ?? []).length, 1)
})

test('correcting the first learning event stores snapshots from its original step, not the current step', () => {
  const db = openDatabase(':memory:')
  try {
    insertNote(db, { id: 'first-learning', title: 'Synthetic', now: NOW })
    const first = recordGrade(db, { noteId: 'first-learning', grade: 3, at: NOW })
    const fixed = recordCorrection(db, { eventId: first.event.id, grade: 2 })
    assert.equal(fixed.event.stateBefore.learningStep, 0)
    assert.equal(fixed.event.stateAfter.learningStep, 0)
    assert.equal(fixed.event.scheduledDays, 5.5 / 1440)
    assert.equal(fixed.event.stateAfter.due, fixed.state.due)
    assert.equal(fixed.state.due, '2026-11-08T10:05:30.000Z')
    const again = recordCorrection(db, { eventId: fixed.event.id, grade: 4 })
    assert.equal(again.event.stateBefore.learningStep, 0)
    assert.equal(again.event.stateAfter.lastGrade, 3)
    assert.equal(again.event.stateAfter.due, again.state.due)
  } finally { db.close() }
})
