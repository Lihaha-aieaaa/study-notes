/**
 * `study_material_order` — the model's only way to change reading order.
 *
 * What is pinned here: the three actions (list / set / swap), the read-back
 * confirmation, the "ask instead of guessing" rule for an ambiguous query, and
 * the refusal of an unparsable position — a failed write must say why.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { openDatabase } from '../src/db.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { createToolDefinitions } from '../src/tools/index.js'

/** Temp dir + database + the tool under test, awaited for cleanup. */
async function withTool(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-material-order-'))
  const db = openDatabase(':memory:')
  try {
    const tools = new Map(createToolDefinitions({ db, paths: {}, selections: {}, now: () => '2026-11-08T12:00:00.000Z' }).map((definition) => [definition.name, definition]))
    const tool = tools.get('study_material_order')
    assert.ok(tool, 'study_material_order must be registered')
    return await body({ dir, db, tool, run: (args) => tool.execute(args, { callId: 'test-order', arguments: args, signal: new AbortController().signal }) })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Register one material at a course-shaped path. */
function material(db, dir, relativePath) {
  const file = path.join(dir, relativePath)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'placeholder-bytes')
  return registerMaterial(db, file)
}

test('list reports the current order, unpositioned materials last and flagged', async () => {
  await withTool(async ({ dir, db, run }) => {
    material(db, dir, 'week2/lecture.pdf')
    material(db, dir, 'week1/lecture.pdf')
    material(db, dir, 'misc/scan_0012.pdf')

    const listed = await run({ list: true })
    assert.equal(listed.action, 'list')
    assert.equal(listed.verified, true)
    assert.deepEqual(listed.order.map((item) => item.order.label), ['week1', 'week2', '未定位'])
    assert.deepEqual(listed.order.map((item) => item.order.missing), [false, false, true])
    assert.deepEqual(listed.order.map((item) => item.position), [1, 2, 3])
  })
})

test('set: 「这份资料是第三周」 writes the position and reads it back', async () => {
  await withTool(async ({ dir, db, run }) => {
    const target = material(db, dir, 'misc/scan_0012.pdf')
    assert.equal(db.prepare('SELECT order_key FROM materials WHERE id = ?').get(target.id).order_key, null)

    const result = await run({ materialId: target.id, order: '第三周' })
    assert.equal(result.ok, true)
    assert.equal(result.action, 'set')
    assert.equal(result.verified, true)
    assert.equal(result.changed[0].before.missing, true)
    assert.equal(result.changed[0].after.label, '第三周')
    assert.equal(result.changed[0].after.key, 3)
    assert.equal(result.changed[0].after.source, 'user')
    // Read-back is from the database, not from the request.
    const row = db.prepare('SELECT * FROM materials WHERE id = ?').get(target.id)
    assert.equal(Number(row.order_key), 3)
    assert.equal(row.order_source, 'user')
    assert.equal(result.order.find((item) => item.materialId === target.id).order.label, '第三周')
  })
})

test('set accepts a date and a bare number too, and refuses nonsense', async () => {
  await withTool(async ({ dir, db, run }) => {
    const target = material(db, dir, 'week9/book.pdf')

    const dated = await run({ materialId: target.id, order: '2024-10-07' })
    assert.equal(dated.changed[0].after.kind, 'date')
    assert.equal(dated.changed[0].after.key, 20003)

    const manual = await run({ materialId: target.id, order: '12' })
    assert.equal(manual.changed[0].after.kind, 'manual')
    assert.equal(manual.changed[0].after.key, 12)

    await assert.rejects(
      run({ materialId: target.id, order: '这周的讲义' }),
      /没看懂这个顺序位/,
    )
    // The failed attempt did not change anything.
    assert.equal(Number(db.prepare('SELECT order_key FROM materials WHERE id = ?').get(target.id).order_key), 12)
  })
})

test('swap: 「这两份换一下」 exchanges both positions and reads back both', async () => {
  await withTool(async ({ dir, db, run }) => {
    const first = material(db, dir, 'week1/a.pdf')
    const second = material(db, dir, 'week2/b.pdf')
    await run({ list: true }) // gives both their path-derived positions

    const swapped = await run({ materialId: first.id, swapWith: second.id })
    assert.equal(swapped.action, 'swap')
    assert.equal(swapped.verified, true)
    assert.equal(swapped.changed[0].after.label, 'week2')
    assert.equal(swapped.changed[1].after.label, 'week1')
    // The table is sorted by position number, so it still reads 1,2 — what moved
    // is which material holds which slot (see `changed` above).
    assert.deepEqual(swapped.order.map((item) => item.order.label), ['week1', 'week2'])
    assert.deepEqual(swapped.order.map((item) => item.materialId), [second.id, first.id])
    assert.equal(Number(db.prepare('SELECT order_key FROM materials WHERE id = ?').get(first.id).order_key), 2)
  })
})

test('an ambiguous query changes nothing and lists the candidates', async () => {
  await withTool(async ({ dir, db, run }) => {
    material(db, dir, '物理/选择性必修第二册.pdf')
    material(db, dir, '物理/选择性必修第三册.pdf')

    const ambiguous = await run({ query: '物理', order: '第三周' })
    assert.equal(ambiguous.ok, false)
    assert.equal(ambiguous.code, 'ambiguous')
    assert.equal(ambiguous.candidates.length, 2)
    // Nothing was written.
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM materials WHERE order_key IS NOT NULL').get().n, 0)

    // A unique query does work.
    const unique = await run({ query: '第二册', order: 'week2' })
    assert.equal(unique.ok, true)
    assert.equal(unique.changed[0].after.label, 'week2')
  })
})

test('unknown ids and mixed requests are refused with a reason', async () => {
  await withTool(async ({ dir, db, run }) => {
    const only = material(db, dir, 'week1/a.pdf')
    const missing = await run({ materialId: 'ff00ff00ff00ff00', order: 'week1' })
    assert.equal(missing.ok, false)
    assert.equal(missing.code, 'unknown-material')

    await assert.rejects(run({ materialId: only.id, order: 'week1', swapWith: only.id }), /一次只做一件事/)
    // An empty request is the read-only listing, not an error.
    const empty = await run({})
    assert.equal(empty.action, 'list')
    assert.equal(empty.order.length, 1)
    // Asking to swap with something that does not resolve is refused.
    const noMatch = await run({ materialId: only.id, swapWith: '化学选修' })
    assert.equal(noMatch.ok, false)
    assert.equal(noMatch.code, 'no-match')
  })
})
