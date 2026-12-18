/**
 * t126：把 t119（两步确认）与 t121（不设上限）欠下的口径钉住。
 *
 * 删 note 是**不可逆**的：正文、排期、事件、图谱边一起没。所以这里守三件事：
 *
 * 1. `confirmed` 不说 → 只回读标题与影响，**库一个字节都不变**；
 * 2. `confirmed: true` → 真删：note / review_state / events / graph_edges 都没，
 *    该笔记的 review_log 同步删除，其他笔记的评分仍在；
 * 3. **不设张数上限**（用户 2026-11-08 定）：一次 60 个 id 也不报错、全删；
 *    不存在的 id 逐条报「没有这张」，不算错。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { createToolDefinitions } from '../src/tools/index.js'

const NOW = '2026-11-08T19:00:00.000Z'

/** 造库 + 取 `study_note_delete`；`count()` 是各表行数的快照。 */
async function withDeleteTool(seed, body) {
  const db = openDatabase(':memory:')
  const count = (sql) => Number(db.prepare(sql).get()?.n ?? 0)
  const snapshot = () => ({
    notes: count('SELECT COUNT(*) AS n FROM notes'),
    state: count('SELECT COUNT(*) AS n FROM review_state'),
    events: count('SELECT COUNT(*) AS n FROM events'),
    log: count('SELECT COUNT(*) AS n FROM review_log'),
    edges: count('SELECT COUNT(*) AS n FROM graph_edges'),
  })
  try {
    seed(db)
    const tool = createToolDefinitions({ db, paths: {}, selections: {}, studyMode: null })
      .find((definition) => definition.name === 'study_note_delete')
    assert.ok(tool, 'study_note_delete 必须注册')
    return await body({ db, snapshot, run: (args) => tool.execute(args) })
  } finally {
    db.close()
  }
}

/** 一张 note + 一条复习流水 + 一条事件 + 一条图谱边（边指向另一张 note）。 */
function twoNotesWithHistory(db) {
  insertNote(db, { id: 'n1', title: '测试用：勾股定理', body: 'B1', tags: ['几何'], now: NOW })
  insertNote(db, { id: 'n2', title: '测试用：相似三角形', body: 'B2', tags: ['几何'], now: NOW })
  db.prepare(
    "INSERT INTO review_log (note_id, at, grade, state_before, state_after) VALUES ('n1', ?, 3, '{}', '{}')",
  ).run(NOW)
  db.prepare("INSERT INTO events (note_id, at, action) VALUES ('n1', ?, 'grade')").run(NOW)
  db.prepare(
    "INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at, relation, evidence) VALUES ('n1','n2','x','model',?,'related','e')",
  ).run(NOW)
}

test('without confirmation nothing is deleted — and the titles are read back for the user to check', async () => {
  await withDeleteTool(twoNotesWithHistory, async ({ snapshot, run }) => {
    const before = snapshot()
    const ask = await run({ noteId: 'n1' })
    assert.equal(ask.deleted, false)
    assert.equal(ask.removedCount, 0)
    assert.match(ask.message, /《测试用：勾股定理》/, '要把标题念出来，用户才认得出删的是哪张')
    assert.match(ask.message, /确认吗/)
    assert.deepEqual(snapshot(), before, '没确认之前，库必须逐项不变')
  })
})

test('confirmed deletes the note, its schedule, its events and its edges — including only its own review history', async () => {
  await withDeleteTool(twoNotesWithHistory, async ({ db, snapshot, run }) => {
    db.exec("INSERT INTO review_log (note_id, at, grade, state_before, state_after) VALUES ('n2', '2026-01-01', 4, '{}', '{}')")
    const other = () => db.prepare("SELECT * FROM review_log WHERE note_id='n2'").all()
    const keep = other()
    const preview = await run({ noteId: 'n1' })
    assert.equal(preview.impact.reviewLogEntries, 1)
    const before = snapshot()
    assert.deepEqual(before, { notes: 2, state: 2, events: 1, log: 2, edges: 1 })

    const done = await run({ noteId: 'n1', confirmed: true })
    assert.equal(done.deleted, true)
    assert.equal(done.removedCount, 1)
    assert.equal(done.impact.reviewLogEntries, 1)
    assert.deepEqual(other(), keep)

    assert.deepEqual(snapshot(), { notes: 1, state: 1, events: 0, log: 1, edges: 0 })
  })
})

test('there is no batch ceiling: 60 ids in one call all go through', async () => {
  const ids = Array.from({ length: 60 }, (_, index) => `m${String(index).padStart(2, '0')}`)
  await withDeleteTool((db) => {
    for (const [index, id] of ids.entries()) {
      insertNote(db, { id, title: `清测试 ${index + 1}`, body: 'B', tags: ['测试'], now: NOW })
    }
  }, async ({ snapshot, run }) => {
    // 确认阶段：全部标题逐条列出（不做「只列前 N 张」），条数 = 传的 id 数
    const ask = await run({ noteIds: ids })
    const listed = ask.message.split('\n').filter((line) => /^\d+\. 《/.test(line))
    assert.equal(listed.length, ids.length, '确认阶段必须把每一张都列出来')
    assert.equal(ask.deleted, false)

    // 真删：60 张全删，不报上限
    const done = await run({ noteIds: ids, confirmed: true })
    assert.equal(done.ok, true)
    assert.equal(done.removedCount, ids.length)
    assert.equal(done.shortfall, 0)
    assert.equal(snapshot().notes, 0)
  })
})

test('an empty request deletes nothing and says so instead of throwing', async () => {
  await withDeleteTool(twoNotesWithHistory, async ({ snapshot, run }) => {
    const before = snapshot()
    const empty = await run({ noteIds: [] })
    assert.equal(empty.ok, false)
    assert.equal(empty.deleted, false)
    assert.match(empty.message, /没给要删的 id/)
    assert.deepEqual(snapshot(), before)
  })
})

test('unknown ids are reported one by one, not treated as an error and not pretended away', async () => {
  await withDeleteTool(twoNotesWithHistory, async ({ snapshot, run }) => {
    const before = snapshot()
    const ghost = await run({ noteIds: ['没有A', '没有B'], confirmed: true })
    assert.equal(ghost.ok, true, '不存在的 id 不是错误')
    assert.equal(ghost.removedCount, 0)
    assert.match(ghost.message, /没有这些 note（没有A、没有B）/)
    assert.deepEqual(snapshot(), before)

    // 混合：存在的那张删掉，不存在的列在「没找到（未删）」
    const mixed = await run({ noteIds: ['n1', '没有C'], confirmed: true })
    assert.equal(mixed.removedCount, 1)
    assert.deepEqual(mixed.missing, ['没有C'])
    assert.match(mixed.message, /没找到（未删）：没有C/)
    assert.equal(snapshot().log, 0, '清除已删卡的流水')
  })
})

test('a note that vanished between confirmation and deletion shows up as a shortfall', async () => {
  await withDeleteTool(twoNotesWithHistory, async ({ db, run }) => {
    // 用户在「确认」之后、模型真删之前，别处（界面 / 另一个进程）把 n2 删了
    db.prepare("DELETE FROM notes WHERE id = 'n2'").run()
    const done = await run({ noteIds: ['n1', 'n2'], confirmed: true })
    assert.equal(done.removedCount, 1)
    assert.equal(done.shortfall, 1)
    assert.match(done.message, /这次给了 2 个 id，实际删掉 1 张，差 1 张/)
  })
})
