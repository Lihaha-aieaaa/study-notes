/**
 * t26: `study_note_create` with a **range** source — the user says
 * "xx 段的 xx 内容给我做 note" and the model locates it by quote instead of the
 * user framing a selection.
 *
 * Pinned here:
 *  1. both sources produce notes with the same anchor / order / source shape;
 *  2. one call can create several notes (「这几段切成 3 张」), each with its own
 *     verifiable quote;
 *  3. a quote that does not match is an error that says where it looked and what
 *     was closest — never a nearby paragraph written as a note;
 *  4. default flow is 先说后建 (plan only, nothing written), `confirm: true` is
 *     the switch that writes.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'

import { openDatabase } from '../src/db.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { createSelectionStore } from '../src/selections.js'
import { notesInReadingOrder } from '../src/order.js'
import { createToolDefinitions } from '../src/tools/index.js'
import { pageParagraphs } from '../src/quote-locate.js'
import { buildPdf } from '../test-support/pdf-fixture.js'

/**
 * A PDF whose pages each hold the given lines as separate text runs.
 *
 * Built here (not in `test-support/`) because only these tests need a book with
 * several paragraphs per page; the ingest fixtures stay the ingest layer's.
 *
 * @param {string[][]} pages One array of lines per page.
 * @returns {Buffer}
 */
function bookPdf(pages) {
  const kids = pages.map((_, index) => `${4 + index * 2} 0 R`).join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]
  pages.forEach((lines, index) => {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + index * 2} 0 R >>`,
    )
    const content = ['BT /F1 12 Tf 40 780 Td']
    lines.forEach((line, lineIndex) => {
      if (lineIndex > 0) content.push('0 -20 Td')
      content.push(`(${line.replace(/[()\\]/g, (char) => `\\${char}`)}) Tj`)
    })
    content.push('ET')
    const stream = zlib.deflateSync(Buffer.from(content.join(' '), 'latin1'))
    objects.push({ dict: `<< /Filter /FlateDecode /Length ${stream.length} >>`, stream })
  })
  return buildPdf(objects)
}

/** Temp dir + database + a registered two-page book + the tools. */
async function withBook(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-range-'))
  const db = openDatabase(':memory:')
  const paths = { assetsDir: path.join(dir, 'assets'), cacheDir: path.join(dir, 'cache') }
  const selections = createSelectionStore()
  try {
    const file = path.join(dir, 'week2', 'lecture.pdf')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bookPdf([
      [
        'Induction: a changing magnetic flux induces an electromotive force.',
        'Faraday law: the induced emf is proportional to the rate of flux change.',
        'Lenz law: the induced current opposes the change that produced it.',
      ],
      [
        'Transformer: two coils share one iron core.',
        'Ideal transformer: the voltage ratio equals the turns ratio.',
      ],
    ]))
    fs.mkdirSync(paths.assetsDir, { recursive: true })
    fs.mkdirSync(paths.cacheDir, { recursive: true })
    const material = registerMaterial(db, file)
    const tools = new Map(createToolDefinitions({ db, paths, selections, now: () => '2026-11-08T13:00:00.000Z' })
      .map((definition) => [definition.name, definition]))
    const tool = tools.get('study_note_create')
    const run = (args) => tool.execute(args, { callId: 'test-range', arguments: args, signal: new AbortController().signal })
    return await body({ dir, db, material, selections, run })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** The three-paragraph split used by several tests. */
const THREE_PARTS = [
  { quote: 'Faraday law: the induced emf is proportional', title: '法拉第定律' },
  { quote: 'Lenz law: the induced current opposes', title: '楞次定律' },
  { quote: 'Ideal transformer: the voltage ratio equals', title: '理想变压器' },
]

test('先说后建: a range call without confirm writes nothing and returns the plan', async () => {
  await withBook(async ({ db, material, run }) => {
    const preview = await run({
      knowledgePoint: '电磁感应',
      materialId: material.id,
      parts: THREE_PARTS,
    })
    assert.equal(preview.ok, true)
    assert.equal(preview.action, 'preview')
    assert.equal(preview.created, 0)
    assert.equal(preview.notes.length, 0)
    assert.equal(preview.plan.length, 3)
    // every part is located and its quote verified against the located body
    assert.deepEqual(preview.plan.map((entry) => entry.quoteVerified), [true, true, true])
    assert.deepEqual(preview.plan.map((entry) => entry.where), ['P.1 第 2 段', 'P.1 第 3 段', 'P.2 第 2 段'])
    assert.match(preview.message, /还没落库/)
    // The ledger is untouched: 先说后建 means no rows at all.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0)
  })
})

test('confirm: true writes every part, each with its own quote and anchor', async () => {
  await withBook(async ({ db, material, run }) => {
    const created = await run({
      knowledgePoint: '电磁感应',
      materialId: material.id,
      parts: THREE_PARTS,
      confirm: true,
    })
    assert.equal(created.action, 'create')
    assert.equal(created.created, 3)
    assert.equal(created.verified, true)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 3)

    // Each note keeps its own quote verbatim inside its body, and its own anchor.
    for (const [index, note] of created.notes.entries()) {
      const part = THREE_PARTS[index]
      assert.equal(note.quote, part.quote)
      assert.equal(note.quoteVerified, true)
      const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(note.noteId)
      assert.ok(row.body.includes(part.quote), `body must contain the quote: ${row.body}`)
      assert.equal(row.title, part.title)
      assert.equal(row.source_page, note.source.page)
      assert.equal(row.source_para_start, note.source.paraStart)
      assert.equal(row.source_material_id, note.source.materialId)
    }
    // three distinct paragraphs, no collapse
    const anchors = created.notes.map((note) => `${note.source.page}:${note.source.paraStart}`)
    assert.deepEqual(anchors, ['1:2', '1:3', '2:2'])
  })
})

test('both sources produce the same note shape, order slot included', async () => {
  await withBook(async ({ db, material, selections, run }) => {
    // source A: a human selection (page 1, paragraph 2 — same text as part 1)
    selections.put({
      text: 'Faraday law: the induced emf is proportional to the rate of flux change.',
      title: 'lecture',
      // The reader sends these three; without `path` the note anchor would be
      // the only field that differs between the two sources.
      path: material.path,
      materialId: material.id,
      page: 1,
      pageEnd: 1,
      paraStart: 2,
      paraEnd: 2,
    })
    const fromSelection = await run({ knowledgePoint: '电磁感应' })
    // source B: a described range for the very same paragraph
    const fromRange = await run({
      knowledgePoint: '电磁感应',
      materialId: material.id,
      parts: [{ quote: 'Faraday law: the induced emf is proportional' }],
      confirm: true,
    })

    assert.equal(fromSelection.created, 1)
    assert.equal(fromRange.created, 1)
    const a = fromSelection.notes[0]
    const b = fromRange.notes[0]
    // Same keys, same anchor/order fields — downstream cannot tell them apart.
    assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort())
    assert.deepEqual(Object.keys(a.source).sort(), Object.keys(b.source).sort())
    for (const key of ['page', 'pageEnd', 'paraStart', 'paraEnd', 'materialId', 'path']) {
      assert.deepEqual(a.source[key], b.source[key], `source.${key} must agree`)
    }
    assert.equal(a.source.selectionId === null, false)
    assert.equal(b.source.selectionId === null, true)
    assert.deepEqual(a.push, b.push)
    assert.deepEqual(a.tags, b.tags)

    // t22's three-level sort puts both under the same material order and page,
    // then by paragraph — no divergence for range-sourced notes.
    const ordered = notesInReadingOrder(db)
    assert.equal(ordered.length, 2)
    for (const note of ordered) {
      assert.equal(note.order.materialOrder, note.order.positioned ? note.order.materialOrder : null)
      assert.equal(typeof note.order.materialOrder, 'number')
      assert.equal(note.order.page, 1)
      assert.equal(note.order.paraStart, 2)
      assert.equal(note.order.positioned, true)
    }
  })
})

test('a quote that does not match is refused with a diagnosis, never a substitute', async () => {
  await withBook(async ({ db, material, run }) => {
    await assert.rejects(
      run({
        knowledgePoint: '电磁感应',
        materialId: material.id,
        parts: [{ quote: 'Completely different sentence about thermodynamics' }],
        confirm: true,
      }),
      (error) => {
        assert.match(error.message, /定位失败/)
        assert.match(error.message, /没找到这段引文/)
        assert.match(error.message, /最接近的是 P\.\d+ 第 \d+ 段/)
        return true
      },
    )
    // Nothing was invented from the nearest paragraph.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0)
  })
})

test('a quote outside the named page range says where it actually is', async () => {
  await withBook(async ({ db, material, run }) => {
    await assert.rejects(
      run({
        knowledgePoint: '变压器',
        materialId: material.id,
        parts: [{ quote: 'Ideal transformer: the voltage ratio equals', page: 1 }],
        confirm: true,
      }),
      (error) => {
        assert.match(error.message, /没有这段引文/)
        assert.match(error.message, /它在 P\.2 第 2 段/)
        return true
      },
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0)
  })
})

test('two parts resolving to the same paragraph are refused as a bad split', async () => {
  await withBook(async ({ db, material, run }) => {
    await assert.rejects(
      run({
        knowledgePoint: '电磁感应',
        materialId: material.id,
        parts: [
          { quote: 'Lenz law: the induced current opposes' },
          { quote: 'the induced current opposes the change' },
        ],
        confirm: true,
      }),
      /同一段/,
    )
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0)
  })
})

test('the two sources cannot be mixed in one call, and a bare range is refused', async () => {
  await withBook(async ({ material, selections, run }) => {
    selections.put({ text: 'something selected here', page: 1 })
    await assert.rejects(
      run({ knowledgePoint: '甲', selectionId: 's-whatever', materialId: material.id, parts: THREE_PARTS }),
      /二选一/,
    )
    await assert.rejects(run({ knowledgePoint: '甲', materialId: material.id }), /需要 parts/)
    await assert.rejects(run({ knowledgePoint: '甲', parts: THREE_PARTS }), /需要 materialId/)
  })
})

test('per-part knowledgePoint and title override the top-level ones', async () => {
  await withBook(async ({ db, material, run }) => {
    const created = await run({
      knowledgePoint: '电磁感应',
      materialId: material.id,
      parts: [
        { quote: 'Faraday law: the induced emf is proportional', knowledgePoint: '法拉第定律', title: '自定义标题' },
        { quote: 'Lenz law: the induced current opposes' },
      ],
      confirm: true,
    })
    const [first, second] = created.notes
    assert.equal(first.title, '自定义标题')
    assert.deepEqual(first.tags, ['法拉第定律'])
    assert.deepEqual(second.tags, ['电磁感应'])
    assert.match(second.title, /电磁感应/)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 2)
  })
})

test('a paragraph is the merged unit, not one extracted line', () => {
  // Real textbooks shed one visual paragraph as several short lines; the range
  // feature addresses "第 N 段", so lines must be merged back into paragraphs.
  const text = [
    '与研究平行四边形、矩形的判定方法类似，我们研究菱形的性质定理的逆命题，',
    '看看它们是否成立．',
    '１．',
    '四边形ABCD是菱形，对角线AC，BD相交于点O．',
    '２．已知菱形的两条对角线长分别是６和８，求菱形的面积．',
    '①',
    '第一个小问的说明。',
  ].join('\n')
  const paragraphs = pageParagraphs(text)
  assert.deepEqual(paragraphs.map((entry) => entry.index), [1, 2, 3, 4])
  // two fragmented lines → one paragraph
  assert.match(paragraphs[0].text, /^与研究平行四边形.*看看它们是否成立．$/)
  // a bare exercise number is glued to the paragraph it numbers, never alone
  assert.match(paragraphs[1].text, /^１．四边形ABCD是菱形/)
  // the next exercise starts its own paragraph (． closes a sentence)
  assert.match(paragraphs[2].text, /^２．已知菱形的两条对角线/)
  assert.match(paragraphs[3].text, /^①第一个小问的说明。$/)
})

test('locating uses the merged paragraph number, and reports it', async () => {
  await withBook(async ({ material, run }) => {
    const preview = await run({
      knowledgePoint: '电磁感应',
      materialId: material.id,
      parts: [{ quote: 'Faraday law: the induced emf is proportional' }],
    })
    // The fixture's lines each end a sentence, so no merging happens there;
    // what matters is that the reported paragraph number is the one stored.
    assert.equal(preview.plan[0].paraStart, 2)
    assert.equal(preview.plan[0].paraEnd, 2)
    const created = await run({
      knowledgePoint: '电磁感应',
      materialId: material.id,
      parts: [{ quote: 'Faraday law: the induced emf is proportional' }],
      confirm: true,
    })
    assert.equal(created.notes[0].source.paraStart, preview.plan[0].paraStart)
    assert.equal(created.notes[0].source.page, preview.plan[0].page)
  })
})
