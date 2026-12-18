/**
 * The six model tools: their schemas, their one-job-each behaviour, and the
 * three parameter principles of design doc §4.13.
 *
 * The registry here is a **stub that mirrors the Host contract** (register a
 * definition, expose `schemas()` exactly the way `@deepseek-ai/dsh-tools`
 * projects them — name / description / parameters). A second, heavier
 * verification against the *real* registry lives in `scripts/verify-tools.mjs`;
 * this file is what runs in `node --test` on any machine.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import { ensureLayout, layout } from '../src/paths.js'
import { createSelectionStore } from '../src/selections.js'
import { findNotes, readNote } from '../src/notes.js'
import { registerTools, TOOL_NAMES } from '../src/tools/index.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { materialPayload } from '../src/material-api.js'
import zlib from 'node:zlib'

import { buildOrderFixturePdf, buildPdf, buildScannedFixturePdf } from '../test-support/pdf-fixture.js'

/**
 * A Host-shaped tools service: `register` keeps the definition, returns a
 * disposer, and `schemas()` projects the model-facing fields only.
 */
function stubTools() {
  const registered = new Map()
  return {
    registered,
    register(definition) {
      registered.set(definition.name, definition)
      return () => registered.delete(definition.name)
    },
    schemas() {
      return [...registered.values()].map((definition) => ({
        name: definition.name,
        description: definition.description,
        parameters: definition.parameters,
      }))
    },
  }
}

/**
 * Temp data dir + open database + selection store, for one async test body.
 *
 * Awaited, not just called: a synchronous `finally` would close the database
 * and delete the directory while the async body is still running.
 */
async function withTools(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-tools-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  try {
    return await body({ dir, paths, db, selections: createSelectionStore() })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * A PDF with `pageCount` text pages of roughly `charsPerPage` characters.
 *
 * Built here (not in test-support) because only the pipeline needs a book long
 * enough to be cut into several notes; the ingest fixtures stay the ingest
 * layer's.
 */
function textPagesPdf(pageCount, charsPerPage = 300) {
  const line = 'The induced electromotive force equals the rate of change of flux. '
  const body = line.repeat(Math.ceil(charsPerPage / line.length)).slice(0, charsPerPage)
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, index) => `${4 + index * 2} 0 R`).join(' ')}] /Count ${pageCount} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]
  for (let index = 0; index < pageCount; index += 1) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
    )
    const content = `BT /F1 11 Tf 40 780 Td (${body}) Tj ET`
    const stream = zlib.deflateSync(Buffer.from(content, 'latin1'))
    objects.push({ dict: `<< /Filter /FlateDecode /Length ${stream.length} >>`, stream })
  }
  return buildPdf(objects)
}

/** Write a PDF next to the data dir and register it. */
function seedMaterial(db, dir, { name = '选择性必修第二册.pdf', buffer = buildOrderFixturePdf() } = {}) {
  const file = path.join(dir, 'books', '物理', name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buffer)
  return registerMaterial(db, file)
}

/** Run one tool by name through the stub registry. */
async function call(tools, name, args) {
  const definition = tools.registered.get(name)
  assert.ok(definition, `tool ${name} is not registered`)
  return definition.execute(args, { callId: `test-${name}`, arguments: args, signal: new AbortController().signal })
}

test('all six tools of §4.13 are registered with a model-visible schema', async () => {
  await withTools(({ db, paths, selections }) => {
    const tools = stubTools()
    const dispose = registerTools({ tools }, { db, paths, selections })

    assert.deepEqual([...tools.registered.keys()], [...TOOL_NAMES])
    for (const name of TOOL_NAMES) {
      const definition = tools.registered.get(name)
      assert.equal(typeof definition.description, 'string')
      assert.ok(definition.description.length > 20, `${name}: description must be usable`)
      assert.equal(definition.parameters.type, 'object')
      assert.equal(typeof definition.output.render, 'function')
      assert.equal(typeof definition.execute, 'function')
      // What the model actually receives.
      const schema = tools.schemas().find((entry) => entry.name === name)
      assert.ok(schema.parameters.properties !== undefined, `${name}: parameters must be visible`)
    }

    dispose()
    assert.equal(tools.registered.size, 0, 'dispose must unregister every tool')
  })
})

test('study_note_create accepts authored text and independent source anchors', async () => {
  await withTools(({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    const parameters = tools.registered.get('study_note_create').parameters
    const names = Object.keys(parameters.properties)
    assert.deepEqual(names.sort(), ['body', 'confirm', 'knowledgePoint', 'materialId', 'parts', 'push', 'selectionId', 'sources', 'title'])
    assert.equal(parameters.properties.body.type, 'string')
    assert.equal(parameters.properties.sources.items.properties.page.type, 'integer')
    assert.equal(parameters.properties.parts.items.properties.materialId.type, 'string')
    assert.deepEqual(parameters.required, ['knowledgePoint'])

    // Batch notes carry their own body and independent source locator.
    const part = parameters.properties.parts.items
    assert.equal(part.type, 'object')
    assert.deepEqual(Object.keys(part.properties).sort(), [
      'body', 'knowledgePoint', 'materialId', 'page', 'pageEnd', 'para', 'paraEnd', 'paraStart', 'quote', 'title',
    ])
    assert.deepEqual(part.required, ['quote'])
    for (const forbidden of ['text', 'content']) {
      assert.ok(!Object.hasOwn(part.properties, forbidden), `parts[] must not accept "${forbidden}"`)
    }
  })
})

test('create reads the body from the selection, verbatim, with its figures', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    const selection = selections.put({
      text: '感应电动势 $\\varepsilon = -\\dfrac{d\\Phi}{dt}$ [图]',
      title: '物理 选择性必修第二册',
      materialId: '3f9c0b1d2e4f5a6b',
      page: 42,
      pageEnd: 42,
      paraStart: 2,
      paraEnd: 2,
      images: ['3f9c0b1d2e4f5a6b/fig-001.jpg'],
    })

    const result = await call(tools, 'study_note_create', {
      knowledgePoint: '法拉第电磁感应定律',
      selectionId: selection.id,
    })

    assert.equal(result.ok, true)
    const stored = readNote(db, result.noteId)
    // Byte-for-byte: the tool copied the selection, it did not re-render it.
    assert.equal(stored.body, '感应电动势 $\\varepsilon = -\\dfrac{d\\Phi}{dt}$ [图]')
    assert.deepEqual(stored.tags, ['法拉第电磁感应定律'])
    assert.deepEqual(stored.images, ['3f9c0b1d2e4f5a6b/fig-001.jpg'])
    assert.equal(stored.source.page, 42)
    assert.equal(stored.source.selectionId, selection.id)
    assert.equal(stored.origin, 'model')
    assert.equal(result.push.scheduled, true)
    assert.equal(result.url, `/study-notes/note/${stored.id}`)
    assert.deepEqual(result.images, [
      { ref: '3f9c0b1d2e4f5a6b/fig-001.jpg', url: '/study-notes/assets/3f9c0b1d2e4f5a6b/fig-001.jpg' },
    ])
  })
})

test('create with an id the store never saw fails with the contract wording and writes nothing', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    selections.put({ text: '第一段' })
    selections.put({ text: '第二段' })

    await assert.rejects(
      call(tools, 'study_note_create', { knowledgePoint: '某个知识点', selectionId: 's-never-seen' }),
      (error) => {
        assert.match(error.message, /选区已失效，请重新框选/)
        return true
      },
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0, 'no note may be invented')
  })
})

test('create works for every accumulated segment: N ids, N notes (t25)', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    // Multi-segment selection: each segment keeps its own id and its own text.
    const first = selections.put({ text: '第一段：勾股定理的逆定理', page: 12 })
    const second = selections.put({ text: '第二段：勾股数', page: 13 })

    await call(tools, 'study_note_create', { knowledgePoint: '勾股定理', selectionId: first.id })
    await call(tools, 'study_note_create', { knowledgePoint: '勾股数', selectionId: second.id })

    const rows = db.prepare('SELECT title, body FROM notes ORDER BY title').all()
    assert.equal(rows.length, 2, 'one note per segment')
    assert.match(rows[0].body, /勾股定理的逆定理/)
    assert.match(rows[1].body, /勾股数/)
  })
})

test('create with no selection at all also fails, never inventing text', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    await assert.rejects(call(tools, 'study_note_create', { knowledgePoint: '空' }), /选区已失效，请重新框选/)
  })
})

test('find → open → quiz is three separate calls, each doing one thing', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    const selection = selections.put({ text: '理想变压器 $U_1/U_2 = n_1/n_2$', title: '物理', page: 7 })
    const created = await call(tools, 'study_note_create', { knowledgePoint: '变压器', selectionId: selection.id })

    const found = await call(tools, 'study_note_find', { query: '变压器' })
    assert.equal(found.count, 1)
    assert.equal(found.notes[0].noteId, created.noteId)
    assert.equal(found.notes[0].source, 'P.7')

    const opened = await call(tools, 'study_note_open', { noteId: created.noteId })
    assert.equal(opened.noteId, created.noteId)
    assert.equal(opened.body, '理想变压器 $U_1/U_2 = n_1/n_2$')
    assert.equal(opened.url, `/study-notes/note/${created.noteId}`)
    // Opening does not create anything.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 1)

    const context = await call(tools, 'study_quiz_start', { noteId: created.noteId })
    assert.equal('form' in context.note, false)
    assert.equal(context.note.body, opened.body)
    assert.deepEqual(context.angles, [])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quiz_sets').get().n, 0)

    const questions = Array.from({ length: 12 }, (_, i) => ({
      kind: '数值代入',
      prompt: `变压器匝数比为 2:1，原边电压 ${2 * (i + 1)} V，求副边电压。`,
      answer: `${i + 1} V`,
    }))
    await assert.rejects(call(tools, 'study_quiz_start', {
      noteId: created.noteId, questions: [...questions, { ...questions[0], answer: ' ' }],
    }), /answer/)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM quiz_sets').get().n, 0)
    const quiz = await call(tools, 'study_quiz_start', { noteId: created.noteId, questions })
    assert.equal(quiz.questionCount, questions.length)
    const stored = db.prepare('SELECT cards FROM quiz_sets WHERE id = ?').get(quiz.roundId)
    const cards = JSON.parse(stored.cards)
    assert.deepEqual(cards.map(({ kind, prompt, answer }) => ({ kind, prompt, answer })), questions)
    assert.ok(cards.every((card) => card.noteId === created.noteId && card.source.pages === 'P.7'))
    const next = await call(tools, 'study_quiz_start', { noteId: created.noteId })
    assert.deepEqual(next.angles, ['数值代入'])
    // A quiz start does not create or edit notes either.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 1)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE result LIKE 'quiz-round:%'").get().n, 1)
  })
})

test('open and quiz refuse an unknown id instead of picking another note', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    selections.put({ text: '有一点内容' })
    await call(tools, 'study_note_create', { knowledgePoint: '甲' })
    await assert.rejects(call(tools, 'study_note_open', { noteId: 'n-nope' }), /没有这张笔记/)
    await assert.rejects(call(tools, 'study_quiz_start', { noteId: 'n-nope' }), /没有这张笔记/)
  })
})

test('source_open resolves an id, and asks instead of guessing when a query matches several', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    const material = seedMaterial(db, paths.dataDir)
    seedMaterial(db, paths.dataDir, { name: '选择性必修第三册.pdf' })

    const byId = await call(tools, 'study_source_open', { materialId: material.id, page: 2 })
    assert.equal(byId.ok, true)
    assert.equal(byId.url, `/study-notes/reader?material=${material.id}&page=2`)
    assert.equal(byId.dataUrl, `/study-notes/material/${material.id}`)

    const ambiguous = await call(tools, 'study_source_open', { query: '物理' })
    assert.equal(ambiguous.ok, false)
    assert.equal(ambiguous.code, 'ambiguous')
    assert.equal(ambiguous.candidates.length, 2)

    const missing = await call(tools, 'study_source_open', { query: '化学' })
    assert.equal(missing.ok, false)
    assert.equal(missing.code, 'no-match')

    const noTarget = await call(tools, 'study_source_open', {})
    assert.equal(noTarget.code, 'no-target')
  })
})

test('relinking to an already registered copy keeps both old URLs and note and edge sources', async () => {
  await withTools(async ({ dir, db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    const old = seedMaterial(db, dir, { name: 'old.pdf' })
    const target = seedMaterial(db, dir, { name: 'new.pdf' })
    fs.unlinkSync(old.path)
    insertNote(db, { id: 'a', title: 'A', body: '原笔记', sourceMaterialId: old.id, sourcePath: old.path, sourcePage: 2 })
    insertNote(db, { id: 'b', title: 'B', body: '正文' })
    db.prepare('UPDATE notes SET source_material_id=?, source_path=?, source_page=2 WHERE id=?').run(old.id, old.path, 'a')
    db.prepare('INSERT INTO note_sources (note_id, ord, material_id, path, page, quote_text, quote_verified) VALUES (?,0,?,?,2,?,1)')
      .run('a', old.id, old.path, '原文')
    db.prepare(`INSERT INTO graph_edges (from_note,to_note,basis,origin,created_at,evidence_material_id,evidence_page)
      VALUES ('a','b','manual','user','2026-11-25',?,2)`).run(old.id)

    const result = await call(tools, 'study_source_relink', { materialId: old.id, path: target.path })
    assert.equal(result.ok, true)
    assert.equal(result.materialId, target.id)
    assert.equal(result.merged, true)
    assert.deepEqual(db.prepare('SELECT id FROM materials').all().map(row => row.id), [target.id])
    const note = readNote(db, 'a')
    assert.equal(note.body, '原笔记')
    assert.equal(note.source.materialId, target.id)
    assert.equal(note.source.path, target.path)
    assert.equal(note.source.page, 2)
    assert.equal(db.prepare('SELECT quote_text FROM note_sources WHERE note_id=?').get('a').quote_text, '原文')
    assert.equal(db.prepare('SELECT evidence_material_id, evidence_page FROM graph_edges').get().evidence_material_id, target.id)
    assert.equal(db.prepare('SELECT evidence_page FROM graph_edges').get().evidence_page, 2)
    const opened = await call(tools, 'study_source_open', { materialId: old.id })
    assert.equal(opened.materialId, target.id)
    assert.deepEqual(findNotes(db, { sourceMaterialId: old.id }).map(note => note.id), ['a'])
    assert.equal(materialPayload(db, paths, old.id).material.id, target.id)
    const retry = await call(tools, 'study_source_relink', { materialId: old.id, path: target.path })
    assert.equal(retry.materialId, target.id)
    assert.equal(retry.ok, true)
  })
})

test('relinking a moved file keeps its ID and rejects different content', async () => {
  await withTools(async ({ dir, db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    const old = seedMaterial(db, dir, { name: 'before.pdf' })
    const other = seedMaterial(db, dir, { name: 'unrelated.pdf', buffer: textPagesPdf(3) })
    const moved = path.join(dir, 'renamed.pdf')
    fs.renameSync(old.path, moved)

    const blocked = await call(tools, 'study_source_relink', { materialId: old.id, path: other.path })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.code, 'content-mismatch')
    assert.equal(db.prepare('SELECT path FROM materials WHERE id=?').get(old.id).path, old.path)
    const result = await call(tools, 'study_source_relink', { materialId: old.id, path: moved })
    assert.equal(result.materialId, old.id)
    assert.equal(db.prepare('SELECT path FROM materials WHERE id=?').get(old.id).path, moved)
    assert.equal((await call(tools, 'study_source_open', { path: moved })).materialId, old.id)
    const payload = materialPayload(db, paths, old.id)
    assert.equal(payload.material.id, old.id)
    assert.ok(fs.existsSync(path.join(paths.cacheDir, old.id + '.json')))
    fs.copyFileSync(other.path, old.path)
    assert.notEqual((await call(tools, 'study_source_open', { path: old.path })).materialId, old.id)
  })
})

test('pipeline runs the whole loop once and is re-runnable without duplicating notes', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    const material = seedMaterial(db, paths.dataDir, { name: '法拉第讲义.pdf', buffer: textPagesPdf(3, 300) })

    const first = await call(tools, 'study_pipeline_run', { materialId: material.id, targetChars: 200 })
    assert.equal(first.ok, true)
    assert.ok(first.notes.created > 0)
    // The estimate is a *sentence*, produced before writing, and repeated as
    // the first line of the answer — "开工前报一句".
    assert.match(first.estimateLine, /预计 \d+ 张 note/)
    assert.match(first.estimateLine, /0 元/)
    assert.equal(first.estimate.notes, first.notes.created)
    assert.ok(first.notes.created >= 2, 'a 3-page book at 200 chars per note is more than one note')
    // t51: 顺序不再写成边（顺序由位置锚点表达），连边器只回报 0，也不许再
    // 产出从属/对比；图上的边只可能是三类知识关系，此时一条都没有。
    assert.equal(first.graph.sequence, 0, '顺序边已停用')
    assert.equal(first.graph.edges, 0, '连边器不再新建边')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM graph_edges').get().n, 0)
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM graph_edges WHERE relation IN ('subordinate', 'contrast')").get().n,
      0,
      '连边器不许产出从属/对比',
    )

    const notes = db.prepare('SELECT * FROM notes').all()
    assert.ok(notes.length > 0)
    for (const note of notes) {
      assert.equal(note.origin, 'pipeline')
      assert.equal(Object.hasOwn(note, 'form'), false)
      assert.equal(note.source_material_id, material.id)
      assert.ok(note.body.length > 0)
    }

    const second = await call(tools, 'study_pipeline_run', { materialId: material.id, targetChars: 200 })
    assert.equal(second.notes.created, 0)
    assert.equal(second.notes.skipped, first.notes.created)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, notes.length)
  })
})

test('pipeline refuses a scanned book instead of pretending it split it', async () => {
  await withTools(async ({ db, paths, selections }) => {
    const tools = stubTools()
    registerTools({ tools }, { db, paths, selections })
    const material = seedMaterial(db, paths.dataDir, { name: '地理图册.pdf', buffer: buildScannedFixturePdf(3) })

    await assert.rejects(
      call(tools, 'study_pipeline_run', { materialId: material.id }),
      /扫描版/,
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0)
  })
})

test('a tool definition outside the Host schema subset fails at build time', async () => {
  const { defineTool } = await import('../src/tools/define.js')
  assert.throws(
    () => defineTool({ name: 'x', description: 'a long enough description', parameters: { type: 'object', properties: { a: { type: 'string', format: 'date' } } }, execute() {} }),
    /unsupported schema keyword "format"/,
  )
  assert.throws(
    () => defineTool({ name: 'x', description: 'a long enough description', parameters: { type: 'array' }, execute() {} }),
    /object-rooted/,
  )
  assert.throws(
    () => defineTool({ name: 'x', description: 'a long enough description', parameters: { type: 'object', properties: {}, required: ['nope'] }, execute() {} }),
    /is not a declared property/,
  )
})
