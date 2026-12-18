/**
 * t4's host-side contract: versions, revert, quiz staleness, the three
 * teaching templates, figure cards, and the two independent selections.
 *
 * These are the promises the panel UI makes; each one is tested at the layer
 * that owns it (notes/revisions/quizzes/templates/routes), so a panel bug and a
 * data bug cannot hide behind each other.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import test from 'node:test'

import { SCHEMA_VERSION, openDatabase } from '../src/db.js'
import { figureCardsFor } from '../src/figure-cards.js'
import { createGraphHandler, graphPayload } from '../src/graph-route.js'
import { createNoteSelectionStore } from '../src/graph-selection.js'
import { ingestMaterial } from '../src/ingest/index.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { createNote, readNote, updateNote } from '../src/notes.js'
import { createNoteHandler } from '../src/note-route.js'
import { noteDetail } from '../src/note-route.js'
import { ensureLayout, layout } from '../src/paths.js'
import { createQuizHandler } from '../src/quiz-route.js'
import { listQuizSets, saveQuizSet } from '../src/quizzes.js'
import { NoModelDraftError, listRevisions, modelDraftState, revertToModelDraft } from '../src/revisions.js'
import { createSelectionHandlerFor, GRAPH_SELECTION_PATH, SELECTION_PATH, createSelectionHandler } from '../src/selection-route.js'
import { createSelectionStore } from '../src/selections.js'
import { buildOrderFixturePdf } from '../test-support/pdf-fixture.js'

async function withHost(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-panel-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  try {
    return await body({ dir, paths, db })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function exchange(url, { method = 'GET', body } = {}) {
  const chunks = []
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
  return { req, res, collected }
}

async function call(handler, url, options) {
  const { req, res, collected } = exchange(url, options)
  await handler(req, res)
  if (!res.writableFinished) await new Promise((resolve) => res.once('finish', resolve))
  res.body = Buffer.concat(collected).toString('utf8')
  res.json = () => JSON.parse(res.body)
  return res
}

function seedNote(db, overrides = {}) {
  return createNote(db, {
    title: '速度公式',
    body: '速度等于路程除以时间。\n$v = s/t$',
    origin: 'model',
    tags: ['运动'],
    source: { page: 42 },
    now: '2026-11-08T00:00:00.000Z',
    ...overrides,
  })
}

/* ── versions ─────────────────────────────────────────────────────────── */

test('a note keeps a version history and the model draft can be restored', async () => {
  await withHost(async ({ db }) => {
    const note = seedNote(db)
    assert.equal(note.rev, 1)
    assert.equal(note.modelRev, 1)
    assert.deepEqual(
      listRevisions(db, note.id).map((revision) => [revision.rev, revision.actor, revision.action]),
      [[1, 'model', 'create']],
    )

    const edited = updateNote(db, note.id, { body: '速度 = 路程 ÷ 时间（改写）' }, { actor: 'user', now: '2026-11-08T01:00:00.000Z' })
    assert.equal(edited.rev, 2)
    assert.deepEqual(edited.revision, { rev: 2, action: 'edit', changed: ['body'] })
    const history = listRevisions(db, note.id)
    assert.equal(history.length, 2)
    assert.deepEqual(history[0].changed, ['body'])
    assert.equal(history[0].actor, 'user')
    assert.equal(modelDraftState(db, edited).differs, true)

    const reverted = revertToModelDraft(db, note.id, { now: '2026-11-08T02:00:00.000Z' })
    assert.equal(reverted.restoredFrom, 1)
    assert.equal(reverted.rev, 3)
    const restored = readNote(db, note.id)
    assert.equal(restored.body, note.body)
    // History is append-only: the edit is still there, and the revert is a row.
    const after = listRevisions(db, note.id)
    assert.deepEqual(after.map((revision) => revision.action), ['revert', 'edit', 'create'])
    assert.equal(modelDraftState(db, restored).differs, false)
  })
})

test('a note with no model draft refuses to revert with a named error', async () => {
  await withHost(async ({ db }) => {
    const note = seedNote(db, { origin: 'user', title: '我自己写的', body: '自己写的一段。' })
    assert.equal(note.modelRev, null)
    assert.equal(modelDraftState(db, note).available, false)
    assert.throws(() => revertToModelDraft(db, note.id), (error) => {
      assert.ok(error instanceof NoModelDraftError)
      assert.equal(error.code, 'no-model-draft')
      return true
    })
    // Nothing was written.
    assert.equal(listRevisions(db, note.id).length, 1)
  })
})

test('a v3 database upgrades to v4 in place and keeps its notes', async () => {
  await withHost(async ({ dir }) => {
    const file = path.join(dir, 'v3.db')
    const first = openDatabase(file)
    const note = seedNote(first)
    // Rewind the row to look like a v3 database: no v4 columns, no v4 tables.
    first.exec('DROP TABLE IF EXISTS note_revisions')
    first.exec('DROP TABLE IF EXISTS quiz_sets')
    first.exec('ALTER TABLE notes DROP COLUMN rev')
    first.exec('ALTER TABLE notes DROP COLUMN model_rev')
    first.exec('PRAGMA user_version = 3')
    first.close()

    const second = openDatabase(file)
    const tables = second
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row.name)
    assert.ok(tables.includes('note_revisions'))
    assert.ok(tables.includes('quiz_sets'))
    // The upgrade must land on the version this code implements, whatever it
    // is: pinning the literal meant every schema bump turned this green test
    // red for no behavioural reason (v5 added the material ordering slot).
    assert.equal(Number(second.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
    const row = readNote(second, note.id)
    assert.equal(row.title, '速度公式')
    assert.equal(row.rev, 1)
    assert.equal(row.modelRev, null)
    second.close()
  })
})

/* ── quiz rounds carry no automatic status (t72) ──────────────────────── */

test('editing a note keeps earlier quiz rounds as-is and attaches no status', async () => {
  await withHost(async ({ db }) => {
    const note = seedNote(db)
    const first = saveQuizSet(db, {
      noteId: note.id,
      noteRev: note.rev,
      cards: [{ index: 1, noteId: note.id, prompt: 'q', answer: 'a' }],
      createdBy: 'model',
      now: '2026-11-08T00:10:00.000Z',
    })
    // 一轮题只记「基于哪一版」，不判断好不好。
    assert.equal(first.noteRev, 1)
    assert.equal('stale' in first, false, 't72：不再给出 stale 判定')
    assert.equal('label' in first, false, 't72：不再贴任何状态文案')

    updateNote(db, note.id, { body: '速度 = 路程 ÷ 时间，改过之后' }, { actor: 'user', now: '2026-11-08T00:20:00.000Z' })

    const kept = listQuizSets(db, note.id)
    assert.equal(kept.length, 1, 'the old round is kept, not deleted')
    assert.equal(kept[0].id, first.id)
    // note 改版之后：旧题原样保留，**没有任何自动标记**。
    assert.equal('stale' in kept[0], false)
    assert.equal('label' in kept[0], false)
    assert.equal(kept[0].currentNoteRev, 2, '版本关系照旧可读')

    const fresh = saveQuizSet(db, {
      noteId: note.id,
      noteRev: 2,
      cards: [{ index: 1, noteId: note.id, prompt: 'q2', answer: 'a2' }],
      createdBy: 'user',
      now: '2026-11-08T00:30:00.000Z',
    })
    const both = listQuizSets(db, note.id)
    assert.deepEqual(both.map((set) => set.id).sort(), [first.id, fresh.id].sort())
    // 两轮都在，谁都没有状态字段——要删/要重出由用户说。
    for (const set of both) {
      assert.equal('stale' in set, false)
      assert.equal('label' in set, false)
    }
  })
})

test('the quiz route stores supplied questions for the current revision and keeps old ones unmarked', async () => {
  await withHost(async ({ db }) => {
    const note = seedNote(db)
    const handler = createQuizHandler({ db, now: () => '2026-11-08T03:00:00.000Z' })

    const withoutQuestions = await call(handler, '/study-notes/quiz', {
      method: 'POST', body: { noteId: note.id },
    })
    assert.equal(withoutQuestions.statusCode, 400)
    assert.deepEqual(listQuizSets(db, note.id), [])
    const questions = [
      { kind: 'apply', prompt: '跑 100 米用了 20 秒，平均速度是多少？', answer: '5 m/s' },
      { kind: 'compare', prompt: '路程相同时，谁用时更短，谁的平均速度更大？', answer: '用时短的平均速度更大。' },
    ]
    const created = await call(handler, '/study-notes/quiz', {
      method: 'POST',
      body: { noteId: note.id, questions },
    })
    assert.equal(created.statusCode, 200)
    const payload = created.json()
    assert.equal(payload.ok, true)
    assert.equal(payload.set.noteRev, 1)
    assert.deepEqual(payload.set.cards.map(({ kind, prompt, answer }) => ({ kind, prompt, answer })), questions)
    assert.equal('staleCount' in payload, false, 't72：不再返回过期计数')

    updateNote(db, note.id, { body: '速度 = 路程 ÷ 时间（第二版正文，够长）' }, { actor: 'user', now: '2026-11-08T03:10:00.000Z' })

    const listed = await call(handler, `/study-notes/quiz?noteId=${encodeURIComponent(note.id)}`)
    assert.equal(listed.statusCode, 200)
    const list = listed.json()
    assert.equal('staleCount' in list, false)
    assert.equal('label' in list.sets[0], false)
    assert.equal('stale' in list.sets[0], false)
    assert.equal(list.sets[0].currentNoteRev, 2)

    const again = await call(handler, '/study-notes/quiz', {
      method: 'POST',
      body: { noteId: note.id, questions },
    })
    const second = again.json()
    assert.equal(second.noteRev, 2)
    assert.equal('staleCount' in second, false)
    assert.equal(listQuizSets(db, note.id).length, 2)
  })
})

/* ── teaching templates ── 2026-11-08 整块删除（用户：检查理解归复习、演示直接让模型画、
 * 概念导入与笔记重复），反向断言在 ui-contract.test.js 里钉住三个词零命中。 */

test('a figure gloss quotes Chinese prose and refuses pinyin or headers', async () => {
  const { figureGloss, figureCaption } = await import('../src/gloss.js')
  assert.deepEqual(figureGloss('勾股定理有广泛应用，下面我们用它解决几个问题．'), {
    gloss: '勾股定理有广泛应用，下面我们用它解决几个问题．',
    glossSource: 'page-text',
  })
  // A cover page's pinyin is not an explanation of its picture.
  assert.equal(figureGloss('SHUXUE YIWU JIAOYU').glossSource, 'none')
  assert.match(figureGloss('!"#$%&\'()*').gloss, /没有抽到可读的中文说明/)
  assert.equal(figureGloss('[图][图]').glossSource, 'none')
  assert.equal(figureCaption({ title: '数学八年级下册', page: 12 }), '数学八年级下册 · P.12')
})

test('a note figure card carries the book, the page and a one-line gloss', async () => {
  await withHost(async ({ dir, db, paths }) => {
    const pdf = path.join(dir, 'figure-book.pdf')
    fs.writeFileSync(pdf, buildOrderFixturePdf())
    const material = registerMaterial(db, pdf, { now: '2026-11-08T00:00:00.000Z' })
    const parsed = ingestMaterial({
      filePath: pdf,
      paths: { assetsDir: paths.assetsDir, cacheDir: paths.cacheDir },
      now: '2026-11-08T00:00:00.000Z',
    })
    const refs = parsed.pages
      .flatMap((page) => page.images ?? [])
      .filter((image) => image.ok === true)
      .map((image) => image.url)
    assert.ok(refs.length > 0, 'the fixture PDF must produce at least one extractable figure')

    const note = createNote(db, {
      title: '配图的一段',
      body: '这一段带一张图。',
      origin: 'model',
      images: [refs[0]],
      source: { materialId: material.id, page: 1, path: pdf },
      now: '2026-11-08T00:00:00.000Z',
    })
    const cards = figureCardsFor(db, paths, note)
    assert.equal(cards.length, 1)
    assert.match(cards[0].url, /^\/study-notes\/assets\//)
    assert.match(cards[0].caption, /·\s*P\.\d+$/)
    assert.ok(cards[0].gloss.length > 0)
    assert.equal(cards[0].pageSource, 'note-source')
    assert.equal(typeof cards[0].glossSource, 'string')
  })
})

test('the note detail joins revisions, draft state, quiz sets and figures', async () => {
  await withHost(async ({ db, paths }) => {
    const note = seedNote(db)
    const handler = createNoteHandler({ db, paths, now: () => '2026-11-08T04:00:00.000Z' })
    const response = await call(handler, `/study-notes/note/${encodeURIComponent(note.id)}?format=json`)
    assert.equal(response.statusCode, 200)
    const detail = response.json()
    assert.equal(detail.note.rev, 1)
    assert.equal(detail.modelDraft.available, true)
    assert.deepEqual(detail.revisions.map((revision) => revision.rev), [1])
    assert.deepEqual(detail.quizSets, [])
    assert.deepEqual(detail.figures, [])

    // Editing over HTTP records the actor and the changed fields, and the
    // detail reflects the new version.
    const put = await call(handler, `/study-notes/note/${encodeURIComponent(note.id)}`, {
      method: 'PUT',
      body: { body: '速度 = 路程 ÷ 时间（从界面改的）' },
    })
    assert.equal(put.statusCode, 200)
    assert.deepEqual(put.json().revision, { rev: 2, action: 'edit', changed: ['body'] })

    const after = (await call(handler, `/study-notes/note/${encodeURIComponent(note.id)}?format=json`)).json()
    assert.equal(after.note.rev, 2)
    assert.deepEqual(after.revisions[0].changed, ['body'])
    assert.equal(after.revisions[0].actor, 'user')
    assert.equal(after.modelDraft.differs, true)

    const revert = await call(handler, `/study-notes/note/${encodeURIComponent(note.id)}/revert`, { method: 'POST' })
    assert.equal(revert.statusCode, 200)
    const body = revert.json()
    assert.equal(body.revision.restoredFrom, 1)
    assert.equal(body.note.rev, 3)

    const userNote = seedNote(db, { origin: 'user', title: '自写', body: '自写的一段话。' })
    const refused = await call(handler, `/study-notes/note/${encodeURIComponent(userNote.id)}/revert`, { method: 'POST' })
    assert.equal(refused.statusCode, 409)
    assert.equal(refused.json().code, 'no-model-draft')
  })
})

/* ── two selections, one each ───────────────────────────────────────── */

test('the reader selection and the graph selection do not clear each other', async () => {
  await withHost(async ({ db }) => {
    const readerStore = createSelectionStore()
    const graphStore = createNoteSelectionStore()
    const reader = createSelectionHandler({ selections: readerStore })
    const graph = createSelectionHandlerFor({ store: graphStore, path: GRAPH_SELECTION_PATH })

    const readerPut = await call(reader, SELECTION_PATH, {
      method: 'POST',
      body: { text: '速度等于路程除以时间', title: '人教数学八年级下册', page: 42, blocks: 1 },
    })
    assert.equal(readerPut.statusCode, 200)
    const graphPut = await call(graph, GRAPH_SELECTION_PATH, {
      method: 'POST',
      body: { noteIds: ['n-1', 'n-2'], notes: [{ id: 'n-1', title: '甲' }, { id: 'n-2', title: '乙' }] },
    })
    assert.equal(graphPut.statusCode, 200)
    assert.equal(graphPut.json().selection.count, 2)

    // Clearing the reader leaves the graph selection alone…
    const cleared = await call(reader, SELECTION_PATH, { method: 'DELETE' })
    assert.equal(cleared.json().cleared, true)
    assert.equal(readerStore.peek(), null)
    assert.equal(graphStore.peek()?.count, 2)

    // …and the graph's own clear does not resurrect or drop the reader's.
    await call(reader, SELECTION_PATH, { method: 'POST', body: { text: '另一段原文', page: 43 } })
    const graphCleared = await call(graph, GRAPH_SELECTION_PATH, { method: 'DELETE' })
    assert.equal(graphCleared.json().cleared, true)
    assert.equal(graphStore.peek(), null)
    assert.equal(readerStore.peek()?.page, 43)
    void db
  })
})

test('the graph endpoint lists notes and the edges between them', async () => {
  await withHost(async ({ db }) => {
    const first = seedNote(db)
    const second = seedNote(db, { title: '密度公式', body: '密度等于质量除以体积。', tags: ['密度'] })
    db.prepare('INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at) VALUES (?, ?, ?, ?, ?)').run(
      first.id,
      second.id,
      '同册顺序',
      'tag',
      '2026-11-08T00:00:00.000Z',
    )
    const payload = graphPayload(db)
    assert.equal(payload.nodes.length, 2)
    assert.equal(payload.edges.length, 1)
    assert.deepEqual(
      [payload.edges[0].from, payload.edges[0].to].sort(),
      [first.id, second.id].sort(),
    )
    assert.equal(payload.nodes[0].rev, 1)
    // t72：图谱节点不再带「过期题」计数。
    assert.equal('staleQuizzes' in payload.nodes[0], false)

    const handler = createGraphHandler({ db })
    const response = await call(handler, '/study-notes/graph')
    assert.equal(response.statusCode, 200)
    assert.equal(response.json().nodes.length, 2)
  })
})

test('the note detail helper is the same one the JSON endpoint uses', async () => {
  await withHost(async ({ db, paths }) => {
    const note = seedNote(db)
    const detail = noteDetail({ db, paths }, note)
    assert.equal(detail.note.id, note.id)
    assert.equal(detail.note.bookTitle, null)
    assert.equal('staleCount' in detail, false, 't72：note 详情不再带过期计数')
  })
})
