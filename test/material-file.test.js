/**
 * `GET /study-notes/material/<id>/file` — the original bytes for the browser's
 * own PDF viewer (2026-11-08 ruling: PDF 用原版，不自己光栅化).
 *
 * The handler is exercised directly: a fake db row points at a real temp file,
 * and the fake response records what would have gone on the wire.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { openDatabase } from '../src/db.js'
import { registerMaterial, relinkMaterial } from '../src/ingest/registry.js'

const { createMaterialFileHandler, parseByteRange } = await import('../src/reader.js')

function tempPdf(bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-file-'))
  const file = path.join(dir, 'book.pdf')
  fs.writeFileSync(file, bytes)
  return file
}

function fakeDb(rows) {
  return { prepare: () => ({ get: (id) => rows[id] }) }
}

function fakeRes() {
  const chunks = []
  const res = {
    status: 0,
    headers: {},
    writeHead(status, headers) {
      this.status = status
      this.headers = headers ?? {}
      return this
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.from(chunk))
      this.ended = true
    },
    write(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.from(chunk))
      return true
    },
    once() {},
    on() {},
    emit() {},
    get body() {
      return Buffer.concat(chunks)
    },
  }
  return res
}

/** Collect the streamed body, then report the fake response. */
async function settled(res) {
  for (let i = 0; i < 400 && res.ended !== true; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return res
}

const BYTES = Buffer.from('%PDF-1.4\n' + 'x'.repeat(500) + '\n%%EOF\n')

test('parseByteRange understands the forms a PDF viewer sends', () => {
  assert.deepEqual(parseByteRange('bytes=0-99', 1000), { start: 0, end: 99 })
  assert.deepEqual(parseByteRange('bytes=500-', 1000), { start: 500, end: 999 })
  assert.deepEqual(parseByteRange('bytes=-100', 1000), { start: 900, end: 999 })
  // Anything else means "send the whole file" (200), which is legal.
  assert.equal(parseByteRange(undefined, 1000), null)
  assert.equal(parseByteRange('bytes=multi,0-1', 1000), null)
  assert.equal(parseByteRange('bytes=1000-2000', 1000), null)
})

test('a PDF is served as application/pdf with a correct length', async () => {
  const file = tempPdf(BYTES)
  const handler = createMaterialFileHandler({ db: fakeDb({ m1: { id: 'm1', path: file, format: 'pdf' } }) })
  const res = fakeRes()
  await handler({ method: 'GET', headers: {} }, res, 'm1')
  await settled(res)
  assert.equal(res.status, 200)
  assert.equal(res.headers['content-type'], 'application/pdf')
  assert.equal(res.headers['content-length'], String(BYTES.length))
  assert.equal(res.headers['accept-ranges'], 'bytes')
})

test('a Range request answers 206 with just those bytes', async () => {
  const file = tempPdf(BYTES)
  const handler = createMaterialFileHandler({ db: fakeDb({ m1: { id: 'm1', path: file, format: 'pdf' } }) })
  const res = fakeRes()
  await handler({ method: 'GET', headers: { range: 'bytes=0-7' } }, res, 'm1')
  await settled(res)
  assert.equal(res.status, 206)
  assert.equal(res.headers['content-range'], `bytes 0-7/${BYTES.length}`)
  assert.equal(res.headers['content-length'], '8')
  assert.equal(res.body.toString('latin1'), '%PDF-1.4')
})

test('an unknown id is 404 and never touches the filesystem', async () => {
  const handler = createMaterialFileHandler({ db: fakeDb({}) })
  const res = fakeRes()
  await handler({ method: 'GET', headers: {} }, res, 'nope')
  assert.equal(res.status, 404)
})

test('a reflowed format has no original-layout view (415, not a silent PDF)', async () => {
  const file = tempPdf(BYTES)
  const handler = createMaterialFileHandler({ db: fakeDb({ m2: { id: 'm2', path: file, format: 'pptx' } }) })
  const res = fakeRes()
  await handler({ method: 'GET', headers: {} }, res, 'm2')
  assert.equal(res.status, 415)
})

test('a moved file is reported (410) instead of serving something else', async () => {
  const handler = createMaterialFileHandler({ db: fakeDb({ m3: { id: 'm3', path: '/nowhere/missing.pdf', format: 'pdf' } }) })
  const res = fakeRes()
  await handler({ method: 'GET', headers: {} }, res, 'm3')
  assert.equal(res.status, 410)
})

test('only GET and HEAD are allowed', async () => {
  const file = tempPdf(BYTES)
  const handler = createMaterialFileHandler({ db: fakeDb({ m1: { id: 'm1', path: file, format: 'pdf' } }) })
  const res = fakeRes()
  await handler({ method: 'POST', headers: {} }, res, 'm1')
  assert.equal(res.status, 405)
  assert.equal(res.headers.allow, 'GET, HEAD')
})

test('the id in the URL is never turned into a path (traversal cannot reach disk)', async () => {
  // The handler only ever looks the id up in the database; a traversal string
  // is simply an id that does not exist.
  const file = tempPdf(BYTES)
  const handler = createMaterialFileHandler({ db: fakeDb({ m1: { id: 'm1', path: file, format: 'pdf' } }) })
  const res = fakeRes()
  await handler({ method: 'GET', headers: {} }, res, '../../../etc/passwd')
  assert.equal(res.status, 404)
})

/* ── the reader page's own assets (render.js, vendored KaTeX) ────────────── */

test('web assets are served with a real content type, and only from web/', async () => {
  const { createWebAssetHandler } = await import('../src/reader.js')
  const webDir = path.resolve(import.meta.dirname, '..', 'web')
  const handler = createWebAssetHandler(webDir)

  const ok = fakeRes()
  await handler({ method: 'GET', headers: {}, url: '/study-notes/web/render.js' }, ok)
  await settled(ok)
  assert.equal(ok.status, 200)
  assert.match(ok.headers['content-type'], /javascript/)
  assert.ok(ok.body.length > 1000, 'render.js should have real bytes')

  // Traversal and unlisted extensions are refused, not silently served.
  for (const url of [
    '/study-notes/web/../../package.json',
    '/study-notes/web/%2e%2e/%2e%2e/package.json',
    '/study-notes/web/reader.html',
    '/study-notes/web/nope.js',
  ]) {
    const bad = fakeRes()
    await handler({ method: 'GET', headers: {}, url }, bad)
    assert.equal(bad.status, 404, `${url} must not be served`)
  }

  const post = fakeRes()
  await handler({ method: 'POST', headers: {}, url: '/study-notes/web/render.js' }, post)
  assert.equal(post.status, 405)
})


test('an old PDF link streams bytes at the relocated registration', async () => {
  const file = tempPdf(BYTES)
  const db = openDatabase(':memory:')
  try {
    const old = registerMaterial(db, file)
    const moved = path.join(path.dirname(file), 'moved.pdf')
    fs.renameSync(file, moved)
    registerMaterial(db, moved)
    assert.equal(relinkMaterial(db, old.id, moved).ok, true)
    const handler = createMaterialFileHandler({ db })
    const res = fakeRes()
    await handler({ method: 'GET', headers: { range: 'bytes=0-7' } }, res, old.id)
    await settled(res)
    assert.equal(res.status, 206)
    assert.deepEqual(res.body, BYTES.subarray(0, 8))
  } finally {
    db.close()
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  }
})

test('PDF If-Range rejects a replacement at the same path even when the size is unchanged', async () => {
  const file = tempPdf(BYTES)
  try {
    const handler = createMaterialFileHandler({ db: fakeDb({ m1: { id: 'm1', path: file, format: 'pdf' } }) })
    const ask = async (headers) => {
      const res = fakeRes()
      await handler({ method: 'GET', headers }, res, 'm1')
      return settled(res)
    }
    const first = await ask({ range: 'bytes=0-7' })
    assert.match(first.headers.etag, /^"[^"]+"$/)
    const unchanged = await ask({ range: 'bytes=8-15', 'if-range': first.headers.etag })
    assert.equal(unchanged.status, 206)
    assert.equal(unchanged.headers.etag, first.headers.etag)
    assert.deepEqual(unchanged.body, BYTES.subarray(8, 16))

    const updated = Buffer.from(BYTES)
    updated[10] ^= 1
    fs.writeFileSync(`${file}.new`, updated)
    fs.renameSync(`${file}.new`, file)
    const replaced = await ask({ range: 'bytes=8-15', 'if-range': first.headers.etag })
    assert.equal(replaced.status, 200)
    assert.notEqual(replaced.headers.etag, first.headers.etag)
    assert.deepEqual(replaced.body, updated)
  } finally {
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  }
})
