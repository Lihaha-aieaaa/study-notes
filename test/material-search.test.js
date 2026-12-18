import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDatabase } from '../src/db.js'
import { materialPayload, MAX_PAYLOAD_CHARS } from '../src/material-api.js'
import { createMaterialHandler } from '../src/material-route.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { ensureLayout, layout } from '../src/paths.js'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-material-search-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  const register = (name, text) => {
    const file = path.join(dir, name + '.md')
    fs.writeFileSync(file, text)
    return registerMaterial(db, file)
  }
  return { paths, db, register }
}
function parsed(pages, extra = {}) {
  return { pages: pages.map((text, i) => ({ index: i + 1, text, chars: text.length })), pageCount: pages.length, sha256: 'fixture', status: 'parsed', avgCharsPerPage: 100, ...extra }
}
function call(handler, url) {
  let status, body
  const res = { writeHead(code) { status = code }, end(value) { body = JSON.parse(value) } }
  return handler({ method: 'GET', url }, res).then(() => ({ status, body }))
}

test('material searches stay in the requested book, including identical terms on different pages', t => {
  const { db, paths, register } = fixture(t)
  const a = register('A', '# A\n共同词'); const b = register('B', '# B\n共同词')
  const ingest = ({ filePath }) => parsed(filePath === a.path ? ['共同词', 'A only'] : ['B only', '共同词'])
  const first = materialPayload(db, paths, a.id, { search: '共同词', ingest })
  const second = materialPayload(db, paths, b.id, { search: '共同词', ingest })
  assert.equal(first.materialId, a.id); assert.equal(second.materialId, b.id)
  assert.deepEqual(first.hits.map(hit => hit.page), [1])
  assert.deepEqual(second.hits.map(hit => hit.page), [2])
  assert.deepEqual(materialPayload(db, paths, a.id, { search: 'B only', ingest }).hits, [])
})

test('search is literal, case-insensitive and normalizes whitespace and PDF ligatures', t => {
  const { db, paths, register } = fixture(t); const row = register('normalization', '# A')
  const ingest = () => parsed(['Bloch\n  theorem and ﬀ electron. <script>x</script> |x| [a+b]', '边界条件', 'not a match'])
  for (const query of ['BLOCH theorem', 'ff electron', '|x|', '[a+b]', '<script>', '边界条件']) {
    const result = materialPayload(db, paths, row.id, { search: query, ingest })
    assert.equal(result.hits.length, 1, query)
    assert.ok(result.hits[0].match.length > 0)
  }
  assert.deepEqual(materialPayload(db, paths, row.id, { search: '.*', ingest }).hits, [])
  assert.deepEqual(materialPayload(db, paths, row.id, { search: '   ', ingest }).hits, [])
})

test('search reaches beyond the reading payload budget, returns bounded excerpts for all matches', t => {
  const { db, paths, register } = fixture(t); const row = register('long', '# long')
  const ingest = () => parsed(['a'.repeat(MAX_PAYLOAD_CHARS + 1), 'tailneedle twice tailneedle'])
  assert.equal(materialPayload(db, paths, row.id, { ingest }).truncated, true)
  const result = materialPayload(db, paths, row.id, { search: 'tailneedle', ingest })
  assert.deepEqual(result.hits.map(hit => hit.page), [2, 2])
  assert.deepEqual(result.hits.map(hit => hit.occurrence), [0, 1])
  assert.equal(result.hits[0].match, 'tailneedle')
  assert.equal(result.pageCount, 2)
  assert.equal(result.pages, undefined)
})

test('image-only materials explicitly report no searchable text without OCR', t => {
  const { db, paths, register } = fixture(t); const row = register('scan', '# scan')
  const result = materialPayload(db, paths, row.id, { search: '图', ingest: () => parsed(['[图]'], { scanned: true, textAvailable: false }) })
  assert.equal(result.textAvailable, false)
  assert.deepEqual(result.hits, [])
})

test('HTTP search requires a material ID and does not fall back to the material catalogue', async t => {
  const { db, paths, register } = fixture(t)
  const a = register('httpA', '# A\n\nOnlyAlpha'); const b = register('httpB', '# B\n\nOnlyBeta')
  const handler = createMaterialHandler({ db, paths })
  const hit = await call(handler, `/study-notes/material/${a.id}?search=OnlyAlpha`)
  assert.equal(hit.status, 200); assert.equal(hit.body.materialId, a.id); assert.equal(hit.body.hits.length, 1)
  assert.deepEqual((await call(handler, `/study-notes/material/${b.id}?search=OnlyAlpha`)).body.hits, [])
  assert.equal((await call(handler, '/study-notes/material?search=OnlyAlpha')).status, 400)
  assert.equal((await call(handler, '/study-notes/material/missing?search=OnlyAlpha')).status, 404)
  assert.equal((await call(handler, `/study-notes/material/${a.id}`)).body.material.id, a.id)
})

test('mixed scanned books still search readable pages and never match placeholder words', t => {
  const { db, paths, register } = fixture(t); const row = register('mixed-scan', '# mixed')
  const ingest = () => parsed(['Cover unique readable word [图]', ...Array(9).fill('[图] [公式] [?]')], { scanned: true, textAvailable: false })
  const result = materialPayload(db, paths, row.id, { search: 'unique', ingest })
  assert.equal(result.textAvailable, true)
  assert.deepEqual(result.hits.map(hit => hit.page), [1])
  assert.deepEqual(materialPayload(db, paths, row.id, { search: '公式', ingest }).hits, [])
})

test('repeated terms enumerate every occurrence in page order, independently for each material', t => {
  const { db, paths, register } = fixture(t)
  const a = register('repeatA', '# A'), b = register('repeatB', '# B')
  const ingest = ({ filePath }) => filePath === a.path
    ? parsed(['Bloch BLOCH bloch', 'absent', 'bLoCh'])
    : parsed(['absent', 'BLOCH bloch'])
  const read = id => materialPayload(db, paths, id, { search: 'bloch', ingest })
  assert.deepEqual(read(a.id).hits.map(h => [h.page, h.occurrence]), [[1, 0], [1, 1], [1, 2], [3, 0]])
  assert.deepEqual(read(b.id).hits.map(h => [h.page, h.occurrence]), [[2, 0], [2, 1]])
})
