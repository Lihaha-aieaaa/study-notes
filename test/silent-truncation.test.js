/**
 * t67：三处静默截断 + 一处静默忽略，改成「显示多少就报多少」。
 *
 * 压测（t58）抓到的不是慢，是数据在、界面不给你、还不说：
 * 1. 复习队列挂着 `LIMIT 500`，1000 张时真到期 614 也只报 500；
 * 2. 检索被 `MAX_FIND_LIMIT = 100` 夹住，2000 张里第 1500 张的词搜不到（假阴性）；
 * 3. `?materialId=X` 被静默忽略，列表跨资料串。
 *
 * 这个文件盯四件事：总数与返回数分开报、超了有 truncated、检索真的下沉到 SQL、
 * materialId 真的生效。图谱默认取完整范围，调用方显式限量时仍如实报告图外数量。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { createNoteHandler } from '../src/note-route.js'
import { MAX_FIND_LIMIT, countNotes, searchNotes } from '../src/notes.js'
import { graphPayload } from '../src/graph-route.js'
import { createNoteFindTool } from '../src/tools/note-find.js'
import { createReviewQueueTool } from '../src/tools/review-queue.js'

const NOW = '2026-11-08T10:00:00.000Z'

/**
 * @param {(ctx: { db: any }) => void | Promise<void>} body
 */
async function withDb(body) {
  const db = openDatabase(':memory:')
  try {
    return await body({ db })
  } finally {
    db.close()
  }
}

/** Insert `count` notes with descending timestamps (newest first). */
function seed(db, count, options = {}) {
  const prefix = options.prefix ?? 'n'
  const materialId = options.materialId ?? 'm1'
  const start = options.start ?? 0
  for (let index = 1; index <= count; index += 1) {
    const ordinal = start + index
    insertNote(db, {
      id: `${prefix}${String(ordinal).padStart(4, '0')}`,
      title: options.titleFor === undefined ? `笔记 ${ordinal}` : options.titleFor(ordinal),
      body: options.bodyFor === undefined ? '正文' : options.bodyFor(ordinal),
      sourceMaterialId: materialId,
      now: new Date(Date.parse('2026-11-08T09:00:00.000Z') - ordinal * 1000).toISOString(),
    })
  }
}

/** GET one URL through the real note handler. */
async function callNote(handler, url) {
  const chunks = []
  const req = { method: 'GET', url, headers: {} }
  const res = {
    statusCode: 0,
    setHeader() {},
    writeHead(code) { this.statusCode = code },
    end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)) },
    write(chunk) { if (chunk) chunks.push(Buffer.from(chunk)) },
    on() {},
  }
  await handler(req, res)
  return { status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
}

test('the review queue reports the real number of due notes (614 of 1000, 1235 of 2000)', async () => {
  // t58 的读数：1000 张里真到期 614；2000 张里 1235。原来一律报 500。
  for (const [total, due] of [[1000, 614], [2000, 1235]]) {
    await withDb(async ({ db }) => {
      seed(db, due, { prefix: 'due' })
      seed(db, total - due, { prefix: 'later', start: due })
      db.prepare("UPDATE review_state SET due = '2026-11-01T00:00:00Z' WHERE note_id LIKE 'due%'").run()
      db.prepare("UPDATE review_state SET due = '2026-12-01T00:00:00Z' WHERE note_id LIKE 'later%'").run()
      const tool = createReviewQueueTool({ db, now: () => NOW })
      const value = await tool.execute({})
      assert.equal(value.dueTotal, due, `${total} 张时到期必须报 ${due}`)
      assert.equal(value.truncated, false, '到期行已全部取回，不该再被截断')
      assert.equal(value.dueCount, due)
      // t74：没有每日上限了——到期多少就列多少。
      assert.equal(value.returnedCount, due)
      assert.equal('cap' in value, false, '每日上限已删')
      assert.notEqual(value.dueTotal, 500)
    })
  }
})

test('the list reports total + returned + truncated instead of silently capping at 100', async () => {
  await withDb(async ({ db }) => {
    seed(db, 150)
    // limit=1000 与 limit=100 不再返回同一份（150 张时前者给全部）。
    const wide = searchNotes(db, { limit: 1000 })
    const narrow = searchNotes(db, { limit: 100 })
    assert.equal(wide.returned, 150)
    assert.equal(narrow.returned, 100)
    assert.notEqual(wide.returned, narrow.returned, '改前这两个数都是 100')
    assert.equal(wide.total, 150)
    assert.equal(wide.truncated, false)
    assert.equal(narrow.truncated, true)
    assert.match(narrow.note, /共 150 张，显示 100 张/)
    assert.equal(countNotes(db), 150)
    assert.ok(MAX_FIND_LIMIT >= 2000, `硬上限要远高于真实库规模，实际 ${MAX_FIND_LIMIT}`)

    // 上限真的到了才截断，并且照样报数。
    const capped = searchNotes(db, { limit: MAX_FIND_LIMIT })
    assert.equal(capped.limit, MAX_FIND_LIMIT)
    assert.equal(capped.truncated, false)
  })
})

test('search runs in SQL: a word that only exists on note #1500 of 2000 is found', async () => {
  await withDb(async ({ db }) => {
    seed(db, 2000, {
      titleFor: (ordinal) => (ordinal === 1500 ? '藏在第一千五百张里的词：微正则配分函数' : `普通笔记 ${ordinal}`),
    })
    const page = searchNotes(db, { query: '微正则配分函数' })
    assert.equal(page.total, 1, '命中数单独报')
    assert.equal(page.returned, 1)
    assert.equal(page.notes[0].id, 'n1500')
    assert.equal(page.truncated, false)

    // 工具层同样要能看到这两个数。
    const tool = createNoteFindTool({ db })
    const value = await tool.execute({ query: '微正则配分函数' })
    assert.equal(value.total, 1)
    assert.equal(value.returned, 1)
    assert.equal(value.truncated, false)
    assert.match(tool.output.render({}, value).map((part) => part.text ?? '').join('\n'), /找到 1 张/)

    // 命中很多时，工具要说「命中 N 张、显示 M 张」而不是只报 M。
    const many = await tool.execute({ query: '普通笔记', limit: 5 })
    assert.equal(many.total, 1999)
    assert.equal(many.returned, 5)
    assert.equal(many.truncated, true)
    assert.match(tool.output.render({}, many).map((part) => part.text ?? '').join('\n'), /命中 1999 张，显示 5 张/)
  })
})

test('?materialId= is honoured by the list route (no more cross-material mixing)', async () => {
  await withDb(async ({ db }) => {
    seed(db, 3, { materialId: 'm1', prefix: 'a' })
    seed(db, 2, { materialId: 'm2', prefix: 'b', start: 3 })
    seed(db, 1, { materialId: 'm3', prefix: 'c', start: 5 })
    const handler = createNoteHandler({ db, paths: undefined, now: () => NOW })

    const all = await callNote(handler, '/study-notes/note')
    assert.equal(all.json.total, 6)
    const materials = new Set(all.json.notes.map((note) => note.source.materialId))
    assert.ok(materials.size > 1, '前提：不过滤时确实跨资料')

    const filtered = await callNote(handler, '/study-notes/note?materialId=m2')
    assert.equal(filtered.status, 200)
    assert.equal(filtered.json.materialId, 'm2')
    assert.equal(filtered.json.total, 2)
    assert.deepEqual([...new Set(filtered.json.notes.map((note) => note.source.materialId))], ['m2'])

    // limit 与 materialId 一起用：两个数都要正确。
    const thin = await callNote(handler, '/study-notes/note?materialId=m1&limit=1')
    assert.equal(thin.json.total, 3)
    assert.equal(thin.json.returned, 1)
    assert.equal(thin.json.truncated, true)
    assert.match(thin.json.note, /共 3 张，显示 1 张/)
  })
})

test('the reading-order list also reports total + returned + truncated (no silent slice at 500)', async () => {
  await withDb(async ({ db }) => {
    seed(db, 620)
    const handler = createNoteHandler({ db, paths: undefined, now: () => NOW })
    const page = await callNote(handler, '/study-notes/note?order=reading')
    assert.equal(page.status, 200)
    assert.equal(page.json.total, 620, '总数要报 620，不是被 slice 掉的 500')
    assert.equal(page.json.returned, 500)
    assert.equal(page.json.truncated, true)
    assert.match(page.json.note, /共 620 张，显示 500 张/)

    const thin = await callNote(handler, '/study-notes/note?order=reading&limit=100')
    assert.equal(thin.json.returned, 100)
    assert.equal(thin.json.total, 620)
    assert.equal(thin.json.truncated, true)
  })
})

test('only an explicit graph limit leaves notes outside and reports their count', async () => {
  await withDb(async ({ db }) => {
    seed(db, 200)
    const payload = graphPayload(db)
    assert.equal(payload.nodes.length, 200)
    assert.equal(payload.scope.total, 200)
    assert.equal(payload.scope.counts.omitted, 0)
    const limited = graphPayload(db, undefined, { limit: 73 })
    assert.equal(limited.nodes.length, 73)
    assert.equal(limited.scope.counts.omitted, 127)
    assert.match(limited.scope.note, /图外还有 127 张/)
  })
})
