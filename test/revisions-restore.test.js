/**
 * t134：**任意一版都能恢复**。
 *
 * t133 把「回退到模型原稿」换成了「历史版本」列表，但只有初稿那一行能点——
 * 因为宿主的 `revertToModelDraft` 只会回到模型那一版。这一单补上
 * 「恢复到第 N 版」：
 *
 * 1. `restoreRevision(db, noteId, rev)` 把那一版的 title/body/tags 写成
 *    **一条新修订**（rev + 1），旧版本一个都不删；
 * 2. 恢复本身也是一条修订（action = `revert`，并记着「从第 N 版恢复」）；
 * 3. 越界不静默：版本号不存在 → 说清现在有第几版到第几版；非正整数 → 直接拒。
 *
 * 为什么坚持「恢复 = 新增一版」而不是「把库改回去」：历史是事实。用户点了
 * 恢复，故事应该是「我在第 4 版把第 1 版的内容又写了一遍」，不是「第 2、3 版
 * 从来没发生过」。
 */
import assert from 'node:assert/strict'
import { Writable } from 'node:stream'
import test from 'node:test'

import { createNote, updateNote } from '../src/notes.js'
import { createNoteHandler } from '../src/note-route.js'
import { openDatabase } from '../src/db.js'
import {
  InvalidRevisionError,
  RevisionNotFoundError,
  listRevisions,
  readRevision,
  restoreRevision,
  revisionRange,
} from '../src/revisions.js'

const T0 = '2026-11-08T00:00:00.000Z'
const T1 = '2026-11-08T01:00:00.000Z'
const T2 = '2026-11-08T02:00:00.000Z'

/**
 * 一张 note 的三版：v1 初稿（模型写的）→ v2 用户改正文 → v3 用户改标题。
 *
 * @returns {{ db: any, id: string }}
 */
function threeVersions() {
  const db = openDatabase(':memory:')
  const note = createNote(db, {
    title: '速度公式',
    body: '速度等于路程除以时间。',
    origin: 'model',
    tags: ['运动'],
    now: T0,
  })
  updateNote(db, note.id, { body: '速度 = 路程 ÷ 时间（v2 写的）' }, { actor: 'user', now: T1 })
  updateNote(db, note.id, { title: '速度公式（v3 标题）' }, { actor: 'user', now: T2 })
  return { db, id: note.id }
}

/* ── 库层：恢复任意一版 ───────────────────────────────────────────── */

test('restoring version 1 writes a NEW revision (+1) with version 1’s content, and keeps every old one', () => {
  const { db, id } = threeVersions()
  try {
    const before = listRevisions(db, id, { includeBody: true })
    assert.deepEqual(before.map((revision) => revision.rev), [3, 2, 1])
    const v1 = readRevision(db, id, 1)

    const result = restoreRevision(db, id, 1, { now: '2026-11-08T03:00:00.000Z' })
    assert.equal(result.restoredFrom, 1)
    assert.equal(result.rev, 4, '恢复要写成下一版，不是把库改回去')

    const after = listRevisions(db, id, { includeBody: true })
    assert.equal(after.length, before.length + 1, '版本总数 +1')
    assert.deepEqual(after.map((revision) => revision.rev), [4, 3, 2, 1], '旧版本全都还在')
    assert.equal(after[0].body, v1.body, '新这一版的正文等于第 1 版正文')
    assert.equal(after[0].title, v1.title)

    // 现在屏幕上的 note 也是第 1 版的内容
    const live = db.prepare('SELECT title, body, tags, rev FROM notes WHERE id = ?').get(id)
    assert.equal(live.body, v1.body)
    assert.equal(Number(live.rev), 4)

    // 旧版本内容一个字节没变
    assert.equal(readRevision(db, id, 2).body, '速度 = 路程 ÷ 时间（v2 写的）')
    assert.equal(readRevision(db, id, 3).title, '速度公式（v3 标题）')
  } finally {
    db.close()
  }
})

test('the restore is itself a version that says which version it came from', () => {
  const { db, id } = threeVersions()
  try {
    restoreRevision(db, id, 2, { now: '2026-11-08T03:00:00.000Z' })
    const newest = listRevisions(db, id)[0]
    assert.equal(newest.action, 'revert')
    assert.equal(newest.restoredFrom, 2, '「从第 2 版恢复」要留在历史里')
    assert.equal(newest.actor, 'user')

    // 不是恢复的版本，restoredFrom 是 null（不编一个 0 出来）
    const plain = listRevisions(db, id).find((revision) => revision.rev === 3)
    assert.equal(plain.restoredFrom, null)
  } finally {
    db.close()
  }
})

test('restoring a version that does not exist names the range it does have', () => {
  const { db, id } = threeVersions()
  try {
    assert.deepEqual(revisionRange(db, id), { min: 1, max: 3, count: 3 })
    assert.throws(() => restoreRevision(db, id, 99, { now: T2 }), (error) => {
      assert.ok(error instanceof RevisionNotFoundError)
      assert.equal(error.code, 'no-such-rev')
      assert.deepEqual(error.range, { min: 1, max: 3, count: 3 })
      assert.match(error.message, /第 99 版不存在/)
      assert.match(error.message, /第 1–3 版/)
      return true
    })
    // 没有静默「回到最新版」：库一点没动
    assert.equal(listRevisions(db, id).length, 3)
  } finally {
    db.close()
  }
})

test('a revision number that is not a positive integer is refused before anything is written', () => {
  const { db, id } = threeVersions()
  try {
    for (const bad of [1.5, 0, -1, 'abc', '', null, undefined, {}, []]) {
      assert.throws(
        () => restoreRevision(db, id, bad, { now: T2 }),
        (error) => error instanceof InvalidRevisionError && error.code === 'bad-rev',
        `${JSON.stringify(bad)} 应当被拒`,
      )
    }
    assert.equal(listRevisions(db, id).length, 3, '报错的那些次都不能动库')

    // 数字字符串是合法输入（JSON 里可能是 "2"）
    assert.equal(restoreRevision(db, id, '2', { now: T2 }).restoredFrom, 2)
  } finally {
    db.close()
  }
})

test('an unknown note is reported as such, not as a bad revision', () => {
  const { db } = threeVersions()
  try {
    assert.equal(restoreRevision(db, 'nope', 1, { now: T2 }), null)
  } finally {
    db.close()
  }
})

/* ── 路由层：POST /revert 收 { rev } ─────────────────────────────── */

function exchange(url, { method = 'GET', body } = {}) {
  const req = {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
    },
  }
  const collected = []
  const res = new Writable({
    write(chunk, _encoding, callback) {
      collected.push(Buffer.from(chunk))
      callback()
    },
  })
  res.statusCode = 0
  res.headers = {}
  res.headersSent = false
  res.writeHead = function writeHead(code, headerMap) {
    this.statusCode = code
    this.headers = headerMap ?? {}
    this.headersSent = true
    return this
  }
  const end = res.end.bind(res)
  res.end = function endAll(chunk, encoding, callback) {
    this.headersSent = true
    if (chunk !== undefined && typeof chunk !== 'function') return end(chunk, encoding, callback)
    return end(chunk, encoding)
  }
  res.body = () => Buffer.concat(collected).toString('utf8')
  res.json = () => JSON.parse(res.body())
  return { req, res }
}

async function postRevert(handler, noteId, body) {
  const { req, res } = exchange(`/study-notes/note/${encodeURIComponent(noteId)}/revert`, { method: 'POST', body })
  await handler(req, res)
  if (!res.writableFinished) await new Promise((resolve) => res.once('finish', resolve))
  return res
}

test('POST /revert {rev} restores that version; 404 / 400 say what went wrong', async () => {
  const { db, id } = threeVersions()
  try {
    const handler = createNoteHandler({ db, now: () => '2026-11-08T04:00:00.000Z' })

    const ok = await postRevert(handler, id, { rev: 1 })
    assert.equal(ok.statusCode, 200)
    const payload = ok.json()
    assert.equal(payload.revision.restoredFrom, 1)
    assert.equal(payload.revision.rev, 4)
    assert.equal(payload.note.rev, 4)

    const missing = await postRevert(handler, id, { rev: 99 })
    assert.equal(missing.statusCode, 404)
    assert.equal(missing.json().code, 'no-such-rev')
    assert.deepEqual(missing.json().range, { min: 1, max: 4, count: 4 })
    assert.match(missing.json().error, /第 99 版不存在/)

    const notInteger = await postRevert(handler, id, { rev: 1.5 })
    assert.equal(notInteger.statusCode, 400)
    assert.equal(notInteger.json().code, 'bad-rev')

    // 没有 body 的老调用保持原样：回到模型原稿（这里是第 1 版，模型写的）
    const legacy = await postRevert(handler, id)
    assert.equal(legacy.statusCode, 200)
    assert.equal(legacy.json().revision.restoredFrom, 1)
  } finally {
    db.close()
  }
})

test('a note the user wrote from scratch still refuses the model-draft revert (409), with no rev given', async () => {
  const db = openDatabase(':memory:')
  try {
    const note = createNote(db, { title: '自写', body: '自己写的一段。', origin: 'user', now: T0 })
    const handler = createNoteHandler({ db, now: () => T2 })
    const refused = await postRevert(handler, note.id)
    assert.equal(refused.statusCode, 409)
    assert.equal(refused.json().code, 'no-model-draft')

    // 但「恢复到第 1 版」对自写的 note 照样成立（第 1 版就是他自己写的那版）
    const restored = await postRevert(handler, note.id, { rev: 1 })
    assert.equal(restored.statusCode, 200)
    assert.equal(restored.json().revision.restoredFrom, 1)
  } finally {
    db.close()
  }
})
