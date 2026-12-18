/**
 * t43: the four review-flow defaults must be visible **in the tool's answer**.
 *
 * The bug this file guards against: `src/schedule.js` (t29) was written and
 * unit-tested but imported by nobody — the queue tool computed its own list and
 * the daily cap, the once-a-day rule, the lapse brake and the carry-over rule
 * never ran. A green unit test on a pure function proved nothing about the tool.
 *
 * So every assertion here is on `study_review_queue`'s returned object (and on
 * the text the model actually sees), never on `planDay()` alone.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { GRADES } from '../src/fsrs.js'
import { recordGrade } from '../src/review-log.js'
import { createToolDefinitions } from '../src/tools/index.js'

/** The Host-supplied clock: the queue's "today" comes from here, never a param. */
const HOST_NOW = '2026-11-08T14:00:00.000Z'
/** Everything below is due yesterday. */
const DUE = '2026-11-07T09:00:00.000Z'

/**
 * A database with `count` notes, all overdue, and the queue tool bound to the
 * Host clock above.
 *
 * @param {number} count
 * @param {(ctx: { db: any, queue: (args?: object) => Promise<any>, render: (value: any) => string, now: () => string }) => Promise<void>} body
 */
async function withQueue(count, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-queue-'))
  const db = openDatabase(':memory:')
  try {
    let now = HOST_NOW
    for (let index = 1; index <= count; index += 1) {
      insertNote(db, {
        id: `n${String(index).padStart(2, '0')}`,
        title: `练习 ${index}`,
        now: '2026-11-01T09:00:00.000Z',
        due: DUE,
      })
    }
    const definition = createToolDefinitions({ db, paths: {}, selections: {}, now: () => now })
      .find((candidate) => candidate.name === 'study_review_queue')
    assert.ok(definition, 'study_review_queue 必须注册')
    await body({
      db,
      now: () => now,
      queue: (args = {}) => definition.execute(args, { callId: 'queue-test', arguments: args, signal: new AbortController().signal }),
      render: (value) => definition.output.render({}, value).map((part) => part.text ?? '').join('\n'),
      setNow: (value) => { now = value },
    })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('① the queue lists every due note; only an explicit limit can shorten it', async () => {
  await withQueue(20, async ({ queue, render }) => {
    const result = await queue({})
    assert.equal(result.ok, true)
    assert.equal(result.dueCount, 20, '20 张都到期')
    // t74：没有每日上限——20 张到期就列 20 张。
    assert.equal(result.returnedCount, 20)
    assert.equal(result.notes.length, 20)
    assert.equal(result.remaining, 0, '全部列出了，没有"今天还剩几张"')
    assert.equal(result.truncated, false)
    assert.equal('cap' in result, false, 'cap 这个隐身上限已删')
    assert.equal('throttled' in result, false, '连错减半已删')

    // The model reads the text: it must say "listed N of N", not a quota.
    const text = render(result)
    assert.match(text, /当前到期 20 张，这次列出 20 张/, text)

    // Only an explicit `limit` shortens the list, and it is reported.
    const small = await queue({ limit: 3 })
    assert.equal(small.returnedCount, 3)
    assert.equal(small.truncated, true)
    assert.equal(small.remaining, 17, '剩下的照实报')
    assert.match(small.reason, /limit=3/)
  })
})

test('② a note reviewed today returns when due and stays absent until then', async () => {
  await withQueue(4, async ({ db, queue }) => {
    recordGrade(db, { noteId: 'n02', grade: GRADES.GOOD, at: HOST_NOW })
    assert.ok(!(await queue({})).notes.some(note => note.noteId === 'n02'))
    db.prepare('UPDATE review_state SET due = ? WHERE note_id = ?').run(DUE, 'n02')
    const again = await queue({})
    assert.ok(again.notes.some(note => note.noteId === 'n02'))
    assert.equal(again.returnedCount, 4)
    assert.equal(again.remaining, 0)
  })
})

test('③ consecutive misses change nothing about how many are listed (t74 removed the brake)', async () => {
  await withQueue(20, async ({ db, queue, render }) => {
    const calm = await queue({})
    assert.equal(calm.returnedCount, 20, '20 张到期就列 20 张')

    recordGrade(db, { noteId: 'n01', grade: GRADES.AGAIN, at: '2026-11-08T09:00:00.000Z' })
    recordGrade(db, { noteId: 'n02', grade: GRADES.AGAIN, at: '2026-11-08T10:00:00.000Z' })
    const stressed = await queue({})
    // 连错仍然被记下来（诚实的历史），但**不再减半**——用户说的「截流不需要管」。
    assert.equal('throttled' in stressed, false, '没有 throttled 这个概念了')
    // 两张“忘了”已再次到期，因此仍列20张，评分不触发按日过滤。
    assert.equal(stressed.returnedCount, 20)
    assert.equal(stressed.consecutiveLapses, 2, '连错次数照旧可读（只是不再影响数量）')
    assert.equal(render(stressed).includes('不硬推完'), false, '那句减半说明也删了')

    // 走完三次学习阶梯（10 分钟 → 3 小时 → 1 天）才轮到 FSRS 的长间隔；
    // 只评一次时下一次是 10 分钟后，14:00 看它仍然到期，测不出"排期把它移出队列"。
    for (const at of ['2026-11-08T09:00:00.000Z', '2026-11-08T09:10:00.000Z', '2026-11-08T12:10:00.000Z']) {
      recordGrade(db, { noteId: 'n03', grade: GRADES.GOOD, at })
    }
    const after = await queue({})
    // 会了那张尚未到期；仅排期本身决定是否在队列中。
    assert.equal(after.returnedCount, 19)
    // 复习过的那张 due 被推到将来，所以"到期"本身就少了一张——这是排期，不是节流。
    assert.equal(after.dueCount, 19)
  })
})

test('④ unfinished work just carries over — there is no quota to double any more', async () => {
  await withQueue(20, async ({ queue }) => {
    const result = await queue({})
    // 全部列出来了，所以没有"未完成"；顺延只在真的没列完（显式 limit）时才有内容。
    assert.equal(result.remaining, 0)
    assert.equal(result.carryOver.carried, 0)

    const small = await queue({ limit: 4 })
    assert.equal(small.carryOver.carried, 16)
    assert.equal('tomorrowLimit' in small.carryOver, false, 't74：不再有"明天上限"')
    assert.equal('doubled' in small.carryOver, false)
    assert.match(small.carryOver.note, /不设上限/)
  })
})

test('⑤ a brand-new note is reviewable immediately (due 为空即到期)，不靠任何上限放行', async () => {
  await withQueue(0, async ({ db, queue }) => {
    // 建一张、一次都没复习过的 note：review_state.due 为空。
    insertNote(db, { id: 'fresh', title: '刚建好的那张', now: HOST_NOW })
    const result = await queue({})
    assert.equal(result.ok, true)
    assert.equal(result.dueTotal, 1, '新 note 没有 due 也算到期')
    assert.deepEqual(result.notes.map((note) => note.noteId), ['fresh'])
    assert.equal(result.notes[0].due, null, 'due 为空就是"未排期"，不是"不能复习"')
    assert.equal(result.truncated, false)
  })
})

test('the queue is still read-only and still takes no clock from the model', async () => {
  await withQueue(3, async ({ db, queue }) => {
    const before = db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n
    const result = await queue({ at: '1999-01-01T00:00:00.000Z' })
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n, before, '队列不能写流水')
    assert.equal(result.now, HOST_NOW, '时间只能来自宿主，模型传的 at 无效')
    assert.equal(result.day, '2026-11-08')
  })
})

test('schedule.js is actually wired in (the module cannot be dead code again)', () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'src', 'tools', 'review-queue.js'), 'utf8')
  assert.match(source, /from '\.\.\/schedule\.js'/, 'queue 必须 import schedule.js')
  assert.match(source, /planDay\(/, '出队必须走 planDay')
  assert.match(source, /carryOver\(/, '顺延必须走 carryOver')
  assert.doesNotMatch(source, /DEFAULT_QUEUE_LIMIT = 15/, '上限不能再在工具里写死一个数字')
})
