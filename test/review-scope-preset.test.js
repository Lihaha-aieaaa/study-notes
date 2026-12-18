/**
 * t126：把 t115–t117 三单欠下的口径钉成常驻测试。
 *
 * 这三条都是「用户说得清楚、实现只靠一次性探针验过」的口径，一旦被改回去，
 * 用户看到的是「复习时模型先把答案念出来了」「说复习 A+B 却回了全部」——
 * 都是**体验层面**的错，只能靠测试守。
 *
 * 1. 队列只给到期信息，旧笔记形式不决定练习方式；返回带四档映射与记分方式；
 * 2. `scope` 是一个 tag 根或多个根（并集），**按 tag 段前缀**匹配：
 *    `凝聚态/电子状态` 属于 `凝聚态`，`凝聚态物理` 不属于；空值 = 全部；
 * 3. 队列「列多少张」不受范围影响（范围内到期多少列多少）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { createToolDefinitions } from '../src/tools/index.js'

const NOW = '2026-11-08T19:00:00.000Z'

/** 造库 + 取 `study_review_queue` 定义（时钟由 Host 注入）。 */
async function withQueue(seed, body) {
  const db = openDatabase(':memory:')
  try {
    seed(db)
    const tool = createToolDefinitions({ db, paths: {}, selections: {}, studyMode: null })
      .find((definition) => definition.name === 'study_review_queue')
    assert.ok(tool, 'study_review_queue 必须注册')
    return await body({
      db,
      run: (args = {}) => tool.execute(args),
      render: (value) => tool.output.render({}, value)[0].text,
    })
  } finally {
    db.close()
  }
}

/** 一张 note；`preset` 写在 review_state 上（那是排期表自己的字段）。 */
function note(db, id, tags, options = {}) {
  insertNote(db, {
    id,
    title: options.title ?? `note ${id}`,
    body: options.body ?? `BODY-${id}`,
    tags,
    now: NOW,
  })
  if (options.preset === 'read') {
    db.prepare("UPDATE review_state SET preset = 'read' WHERE note_id = ?").run(id)
  }
}

/* ── 1. 复习 = 出题，不是念卡片 ───────────────────────────────────── */

test('the queue treats legacy quiz and summary notes alike and lets the skill use their context', async () => {
  await withQueue((db) => {
    note(db, 'q1', ['勾股定理/证明'])
    note(db, 'r1', ['数论/费马'], { preset: 'read' })
  }, async ({ run, render }) => {
    const value = await run()
    assert.deepEqual(value.notes.map((note) => note.noteId).sort(), ['q1', 'r1'])
    for (const entry of value.notes) {
      assert.equal('form' in entry, false)
      assert.equal('preset' in entry, false)
      assert.equal('body' in entry, false)
      assert.ok(entry.title && entry.tags.length > 0)
    }
    assert.equal(JSON.stringify(value).includes('BODY-'), false)
    assert.match(render(value), /study_quiz_start/)
  })
})

test('the four grades and “record with study_review_record” are in the answer, not left to the model', async () => {
  await withQueue((db) => {
    note(db, 'q1', ['甲'])
  }, async ({ run, render }) => {
    const value = await run()
    assert.deepEqual(value.grading.scale, [
      { grade: 1, label: '忘了' },
      { grade: 2, label: '勉强' },
      { grade: 3, label: '会了' },
      { grade: 4, label: '太简单' },
    ])
    assert.match(value.grading.how, /study_review_record/)
    assert.match(value.grading.how, /confirmed=true/)
    // 人话渲染里也要有，否则用户看不到档位。
    const text = render(value)
    assert.match(text, /忘了=1/)
    assert.match(text, /太简单=4/)
  })
})

/* ── 2. scope：一个根 / 多个根（并集）/ 空值 / 无效根 ───────────────── */

/** 三个根 + 一个「名字像但不在同一棵树下」的根。 */
const SCOPE_SEED = (db) => {
  note(db, 'a1', ['凝聚态/电子状态'])
  note(db, 'b1', ['热力学/第二定律'])
  note(db, 'c1', ['量子力学/波函数'])
  note(db, 'x1', ['凝聚态物理/导论'])
}

test('scope takes one root, an array of roots (union), and nothing at all (= everything)', async () => {
  await withQueue(SCOPE_SEED, async ({ run }) => {
    const everything = await run()
    assert.equal(everything.scope.text, '范围：全部')
    assert.equal(everything.returnedCount, 4)

    const single = await run({ scope: '凝聚态' })
    assert.equal(single.scope.text, '范围：凝聚态')
    assert.deepEqual(single.notes.map((entry) => entry.noteId), ['a1'])

    const pair = await run({ scope: ['凝聚态', '热力学'] })
    assert.equal(pair.scope.text, '范围：凝聚态、热力学')
    assert.deepEqual(pair.notes.map((entry) => entry.noteId).sort(), ['a1', 'b1'])
    // 多根 ≠ 全部：这两个数必须不同，否则「并集」没生效。
    assert.notEqual(pair.returnedCount, everything.returnedCount)
  })
})

test('scope matches whole tag segments — 凝聚态/电子状态 is under 凝聚态, 凝聚态物理 is not', async () => {
  await withQueue(SCOPE_SEED, async ({ run }) => {
    const value = await run({ scope: '凝聚态' })
    const ids = value.notes.map((entry) => entry.noteId)
    assert.deepEqual(ids, ['a1'], '子标签要落进来，名字像的别的根不许被拖进来')
    assert.equal(ids.includes('x1'), false, '「凝聚态物理」不属于「凝聚态」——不做模糊包含')

    // 反向：查它自己的根才命中。
    assert.deepEqual((await run({ scope: '凝聚态物理' })).notes.map((entry) => entry.noteId), ['x1'])
  })
})

test('empty scope means “no limit”, and duplicate roots count once', async () => {
  await withQueue(SCOPE_SEED, async ({ run }) => {
    for (const empty of [[], '', '   ', undefined]) {
      const value = await run({ scope: empty })
      assert.equal(value.scope.text, '范围：全部', `空值（${JSON.stringify(empty)}）应等于不传`)
      assert.equal(value.returnedCount, 4)
    }
    const repeated = await run({ scope: ['凝聚态', '凝聚态'] })
    assert.equal(repeated.scope.text, '范围：凝聚态', '重复的根在回显里也只出现一次')
    assert.equal(repeated.returnedCount, 1)
  })
})

test('a root with no due notes says so per root instead of silently dropping it', async () => {
  await withQueue(SCOPE_SEED, async ({ run }) => {
    const value = await run({ scope: ['凝聚态', '不存在'] })
    assert.equal(value.scope.text, '范围：凝聚态、不存在')
    assert.deepEqual(value.notes.map((entry) => entry.noteId), ['a1'])
    assert.deepEqual(value.scope.emptyRoots, ['不存在：0 张'])

    // 整个范围都空：回 0，并说清是哪个范围，而不是「今天没活」。
    const none = await run({ scope: '不存在' })
    assert.equal(none.returnedCount, 0)
    assert.match(none.scope.note, /没有属于「不存在」的到期 note/)
  })
})

test('scoping never shortens the list beyond the scope itself (no hidden cap)', async () => {
  await withQueue((db) => {
    for (let index = 0; index < 30; index += 1) note(db, `m${index}`, ['凝聚态/子'])
  }, async ({ run, render }) => {
    const value = await run({ scope: '凝聚态' })
    assert.equal(value.returnedCount, 30, '范围内到期多少列多少')
    assert.equal(value.truncated, false)
  })
})
