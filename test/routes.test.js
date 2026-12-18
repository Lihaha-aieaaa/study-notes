/**
 * The HTTP surface: note page + JSON + edit + delete, the selection resource,
 * the material JSON, and — the promise that makes GenUI `image` work — a real
 * extracted figure served with the right Content-Type.
 *
 * The figure test uses the **ingest layer's own output**: the fixture PDF is
 * parsed, the file lands in `assets/<id>/fig-001.jpg`, and the request goes
 * through the same handler the Host registers. Nothing is hand-written into
 * the assets directory.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { ASSET_PREFIX, createAssetHandler, figureRef, figureUrl, resolveFigure } from '../src/assets.js'
import { openDatabase } from '../src/db.js'
import { ingestMaterial } from '../src/ingest/index.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { ensureLayout, layout } from '../src/paths.js'
import { createSelectionStore } from '../src/selections.js'
import { createNote } from '../src/notes.js'
import { createMaterialHandler, MATERIAL_PATH } from '../src/material-route.js'
import { createNoteHandler } from '../src/note-route.js'
import { createSelectionHandler, SELECTION_PATH } from '../src/selection-route.js'
import { buildOrderFixturePdf, buildScannedFixturePdf } from '../test-support/pdf-fixture.js'

/** Temp layout + database, awaited so async bodies finish before cleanup. */
async function withHost(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-routes-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  try {
    return await body({ dir, paths, db, selections: createSelectionStore() })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** One request/response pair, with a buffered body. */
function exchange(url, { method = 'GET', body, headers = {} } = {}) {
  const chunks = []
  const req = {
    method,
    url,
    headers,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) chunks.push(Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
      for (const chunk of chunks) yield chunk
    },
  }
  const collected = []
  // A Writable, because the asset handler streams (`createReadStream().pipe(res)`).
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
  res.setHeader = function setHeader(name, value) {
    this.headers[name.toLowerCase()] = value
  }
  const endStream = res.end.bind(res)
  res.end = function end(chunk, encoding, callback) {
    this.headersSent = true
    if (chunk !== undefined && typeof chunk !== 'function') return endStream(chunk, encoding, callback)
    return endStream(chunk, encoding)
  }
  return { req, res, collected }
}

/**
 * Call a handler and return the response once its body has actually been
 * written (the asset handler streams, so `end()` returning is not enough).
 */
async function call(handler, url, options) {
  const { req, res, collected } = exchange(url, options)
  await handler(req, res)
  if (!res.writableFinished) {
    await new Promise((resolve) => res.once('finish', resolve))
  }
  res.bytes = Buffer.concat(collected)
  res.body = res.bytes.toString('utf8')
  return res
}

test('a figure reference round-trips: ref → URL → file, and nothing else does', () => {
  assert.equal(figureRef('3f9c0b1d2e4f5a6b/fig-001.jpg'), '3f9c0b1d2e4f5a6b/fig-001.jpg')
  assert.equal(figureRef('/study-notes/assets/3f9c0b1d2e4f5a6b/fig-001.jpg'), '3f9c0b1d2e4f5a6b/fig-001.jpg')
  assert.equal(figureUrl('3f9c0b1d2e4f5a6b/fig-001.jpg'), `${ASSET_PREFIX}/3f9c0b1d2e4f5a6b/fig-001.jpg`)
  for (const bad of ['../fig.jpg', 'book/../../x.png', 'book/x.txt', 'book', 'a/b/c.png', '', '/book//x.png']) {
    assert.equal(figureRef(bad), null, `must refuse ${JSON.stringify(bad)}`)
    assert.equal(figureUrl(bad), null)
  }
})

test('the asset route serves figures the extractor actually wrote, with the right Content-Type', async () => {
  await withHost(async ({ dir, paths, db }) => {
    // Two fixtures on purpose: one yields a re-encoded PNG (Flate RGB), the
    // other a pass-through JPEG (DCTDecode), so both Content-Types are checked
    // against real extractor output rather than a hand-written file.
    const pngBook = path.join(dir, 'png-book.pdf')
    fs.writeFileSync(pngBook, buildOrderFixturePdf())
    registerMaterial(db, pngBook)
    const jpgBook = path.join(dir, 'jpg-book.pdf')
    fs.writeFileSync(jpgBook, buildScannedFixturePdf(1))
    registerMaterial(db, jpgBook)

    const parsePaths = { assetsDir: paths.assetsDir, cacheDir: paths.cacheDir }
    const figures = [
      ...ingestMaterial({ filePath: pngBook, paths: parsePaths }).pages.flatMap((page) => page.images),
      ...ingestMaterial({ filePath: jpgBook, paths: parsePaths }).pages.flatMap((page) => page.images),
    ].filter((image) => image.ok === true)

    assert.ok(figures.length > 0, 'the fixtures must yield decodable figures')
    assert.ok(figures.some((figure) => figure.ext === 'png'), 'a PNG figure')
    assert.ok(figures.some((figure) => figure.ext === 'jpg'), 'a JPEG figure')

    const handler = createAssetHandler(paths.assetsDir)
    for (const figure of figures) {
      const response = await call(handler, figure.url)
      assert.equal(response.statusCode, 200, `expected 200 for ${figure.url}`)
      assert.equal(response.headers['content-type'], figure.ext === 'png' ? 'image/png' : 'image/jpeg')
      assert.equal(response.headers['x-content-type-options'], 'nosniff')
      assert.match(response.headers['content-security-policy'], /sandbox/)
      // The bytes served are the bytes on disk — not a placeholder, not empty.
      const onDisk = fs.readFileSync(resolveFigure(paths.assetsDir, figure.url))
      assert.deepEqual(response.bytes, onDisk)
      assert.ok(onDisk.length > 8)
      if (figure.ext === 'png') assert.deepEqual([...onDisk.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47])
      else assert.deepEqual([...onDisk.subarray(0, 2)], [0xff, 0xd8])
    }

    // ...and the same fence still refuses traversal after the extension.
    for (const attempt of [`${ASSET_PREFIX}/../../../etc/passwd.jpg`, `${ASSET_PREFIX}/%2e%2e/%2e%2e/x.jpg`, `${ASSET_PREFIX}/book.txt`]) {
      assert.equal((await call(handler, attempt)).statusCode, 404, `must refuse ${attempt}`)
    }
  })
})

test('a note page renders its body, anchor and figure; the JSON twin agrees', async () => {
  await withHost(async ({ db }) => {
    const note = createNote(db, {
      title: '法拉第电磁感应定律',
      body: '第一段 $\\varepsilon = -d\\Phi/dt$\n\n第二段 <script>alert(1)</script>',
      tags: ['电磁感应'],
      images: ['3f9c0b1d2e4f5a6b/fig-001.jpg'],
      source: { path: '/books/物理.pdf', page: 42, pageEnd: 44, paraStart: 2, paraEnd: 3 },
    })
    const handler = createNoteHandler({ db })

    const page = await call(handler, `/study-notes/note/${note.id}`)
    assert.equal(page.statusCode, 200)
    assert.match(page.headers['content-type'], /text\/html/)
    assert.match(page.headers['content-security-policy'], /default-src 'none'/)
    assert.match(page.body, /法拉第电磁感应定律/)
    assert.match(page.body, /P\.42–44/)
    assert.match(page.body, /电磁感应/)
    assert.match(page.body, new RegExp(`${ASSET_PREFIX}/3f9c0b1d2e4f5a6b/fig-001.jpg`))
    // The body is escaped, never executed.
    assert.match(page.body, /&lt;script&gt;/)
    assert.doesNotMatch(page.body, /<script>alert/)

    const json = await call(handler, `/study-notes/note/${note.id}?format=json`)
    assert.equal(json.statusCode, 200)
    const parsed = JSON.parse(json.body)
    assert.equal(parsed.note.id, note.id)
    assert.equal(parsed.note.source.page, 42)

    const list = await call(handler, '/study-notes/note?query=法拉第')
    assert.equal(JSON.parse(list.body).count ?? JSON.parse(list.body).notes.length, 1)

    const unknown = await call(handler, '/study-notes/note/n-nope?format=json')
    assert.equal(unknown.statusCode, 404)
  })
})

test('a note can be edited and deleted over HTTP, and the edit is attributed', async () => {
  await withHost(async ({ db }) => {
    const note = createNote(db, { title: '原标题', body: '原正文' })
    const handler = createNoteHandler({ db })

    const edited = await call(handler, `/study-notes/note/${note.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: { title: '我改的标题' },
    })
    assert.equal(edited.statusCode, 200)
    assert.equal(JSON.parse(edited.body).note.title, '我改的标题')

    const event = db.prepare("SELECT * FROM events WHERE action = 'edit'").get()
    assert.equal(event.actor, 'user')

    db.prepare("INSERT INTO review_log (note_id, at, grade, state_before, state_after) VALUES (?, '2026-01-01', 3, '{}', '{}')").run(note.id)
    const removed = await call(handler, `/study-notes/note/${note.id}`, { method: 'DELETE' })
    assert.equal(removed.statusCode, 200)
    assert.equal(db.prepare('SELECT id FROM review_log WHERE note_id=?').get(note.id), undefined)
    assert.equal((await call(handler, `/study-notes/note/${note.id}?format=json`)).statusCode, 404)

    const notAllowed = await call(handler, `/study-notes/note/${note.id}`, { method: 'POST' })
    assert.equal(notAllowed.statusCode, 405)
  })
})

test('the selection resource records, reads back and clears — and keeps the contract wording', async () => {
  await withHost(async ({ selections }) => {
    const handler = createSelectionHandler({ selections })

    const empty = await call(handler, SELECTION_PATH)
    assert.equal(JSON.parse(empty.body).selection, null)

    const posted = await call(handler, SELECTION_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        text: '感应电动势 $\\varepsilon$',
        title: '物理 选择性必修第二册',
        materialId: '3f9c0b1d2e4f5a6b',
        page: 42,
        blocks: 1,
        images: ['3f9c0b1d2e4f5a6b/fig-001.jpg'],
      },
    })
    assert.equal(posted.statusCode, 200)
    const saved = JSON.parse(posted.body).selection
    assert.match(saved.id, /^s-[0-9a-f]+$/)
    assert.equal(saved.page, 42)
    assert.deepEqual(saved.images.map((image) => image.ref), ['3f9c0b1d2e4f5a6b/fig-001.jpg'])

    const read = await call(handler, SELECTION_PATH)
    assert.equal(JSON.parse(read.body).selection.id, saved.id)

    const cleared = await call(handler, SELECTION_PATH, { method: 'DELETE' })
    assert.equal(JSON.parse(cleared.body).cleared, true)
    assert.equal(JSON.parse((await call(handler, SELECTION_PATH)).body).selection, null)

    const emptyPost = await call(handler, SELECTION_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: { text: '   ' },
    })
    assert.equal(emptyPost.statusCode, 400)
    assert.match(JSON.parse(emptyPost.body).error, /needs text/)

    const badJson = await call(handler, SELECTION_PATH, { method: 'POST', body: '{not json' })
    assert.equal(badJson.statusCode, 400)
    assert.equal((await call(handler, SELECTION_PATH, { method: 'PATCH' })).statusCode, 405)
  })
})

test('the material endpoint parses on demand and reports the same figure URLs', async () => {
  await withHost(async ({ dir, paths, db }) => {
    const file = path.join(dir, '物理', '选择性必修第二册.pdf')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buildOrderFixturePdf())
    const material = registerMaterial(db, file)
    const handler = createMaterialHandler({ db, paths })

    const response = await call(handler, `${MATERIAL_PATH}/${material.id}`)
    assert.equal(response.statusCode, 200)
    const payload = JSON.parse(response.body)
    assert.equal(payload.ok, true)
    assert.equal(payload.material.id, material.id)
    assert.equal(payload.pageCount, 2)
    assert.equal(payload.unit, 'page')
    assert.match(payload.pages[0].text, /Speed formula/)
    const figure = payload.pages[0].images.find((image) => image.ok)
    assert.match(figure.url, new RegExp(`^${ASSET_PREFIX}/${material.id}/fig-\\d+\\.(png|jpg)$`))
    // The registry row advanced, which is this layer's job (not ingest's).
    assert.equal(JSON.parse((await call(handler, `${MATERIAL_PATH}/${material.id}?page=2`)).body).pages.length, 1)

    assert.equal((await call(handler, `${MATERIAL_PATH}/nope`)).statusCode, 404)
    const list = await call(handler, MATERIAL_PATH)
    assert.equal(JSON.parse(list.body).materials.length, 1)
    assert.equal((await call(handler, MATERIAL_PATH, { method: 'POST' })).statusCode, 405)
  })
})

test('a figure from the real textbook comes back over HTTP with the right type', async (t) => {
  // Same real-sample resolution as `ingest-real.test.js`: the machine either
  // has `ChinaTextbook/` or the env override, otherwise this skips with a
  // stated reason (never a silent pass).
  const here = path.dirname(fileURLToPath(import.meta.url))
  const repoRoot = path.resolve(here, '../../..')
  const textbookRoot = path.join(repoRoot, 'ChinaTextbook')
  const candidate = process.env.STUDY_NOTES_SAMPLE_TEXT_PDF
    ?? '初中（五•四学制）/数学/人教版-人民教育出版社/八年级/义务教育教科书（五•四学制）·数学八年级下册.pdf'
  const absolute = path.isAbsolute(candidate) ? candidate : path.join(textbookRoot, candidate)
  if (!fs.existsSync(absolute)) {
    t.skip(`no sample textbook at ${absolute} and no STUDY_NOTES_SAMPLE_TEXT_PDF`)
    return
  }

  await withHost(async ({ paths, db }) => {
    const material = registerMaterial(db, absolute)
    const parsed = ingestMaterial({ filePath: absolute, paths: { assetsDir: paths.assetsDir, cacheDir: paths.cacheDir } })
    const figures = parsed.pages.flatMap((page) => page.images).filter((image) => image.ok === true)
    assert.ok(figures.length > 0, 'the real book must yield servable figures')
    const figure = figures[0]
    assert.ok(figure.url.startsWith(`${ASSET_PREFIX}/${material.id}/`), figure.url)

    const response = await call(createAssetHandler(paths.assetsDir), figure.url)
    assert.equal(response.statusCode, 200)
    assert.match(response.headers['content-type'], /^image\/(jpeg|png)$/)
    const onDisk = fs.readFileSync(resolveFigure(paths.assetsDir, figure.url))
    assert.deepEqual(response.bytes, onDisk)
    assert.ok(response.bytes.length > 1024, `a real figure, not a stub: ${response.bytes.length} bytes`)
  })
})
