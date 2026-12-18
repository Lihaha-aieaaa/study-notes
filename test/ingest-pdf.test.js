/**
 * PDF ingest: placeholders in source order, per-page counts, scanned verdict,
 * and the promise that the original file is only ever read.
 *
 * The fixtures are built byte by byte in `test-support/pdf-fixture.js`, so each
 * assertion below corresponds to a structural feature of the file rather than to
 * whatever a particular textbook happened to contain.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CACHE_VERSION, IngestError, ingestMaterial, readCache, writeCache } from '../src/ingest/index.js'
import { auditFigures } from '../src/figures.js'
import { visibleCharCount } from '../src/ingest/placeholder-marks.js'
import { sha256OfFile } from '../src/ingest/registry.js'
import { judgeScanned } from '../src/ingest/scanned.js'
import { extractPdf } from '../src/ingest/pdf/index.js'
import { ensureLayout, layout } from '../src/paths.js'
import { buildOrderFixturePdf, buildScannedFixturePdf } from '../test-support/pdf-fixture.js'

/** Create a throwaway data directory, run `body`, always clean up. */
function withDataDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-ingest-'))
  try {
    return body({ root: dir, paths: ensureLayout(layout(path.join(dir, 'data'))) })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Write a fixture next to the temp data dir. */
function writeFixture(root, name, buffer) {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buffer)
  return file
}

/** Every regular file under a directory. */
function listFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full))
    else out.push(full)
  }
  return out
}

test('a figure, a formula and text keep their source order', () => {
  const result = extractPdf(buildOrderFixturePdf())
  assert.equal(result.pageCount, 2)

  const page = result.pages[0]
  assert.equal(page.text, 'Speed formula[图]\n[公式]\nend of page[图]')
  // Position, not just presence: this is the whole point of the rule.
  const text = page.text.indexOf('Speed formula')
  const figure = page.text.indexOf('[图]')
  const formula = page.text.indexOf('[公式]')
  const tail = page.text.indexOf('end of page')
  assert.ok(text < figure && figure < formula && formula < tail, `unexpected order: ${page.text}`)
  assert.deepEqual(page.placeholders, { image: 2, formula: 1, unmapped: 0 })
})

test('an image we cannot decode still leaves [图] and reports why', () => {
  const page = extractPdf(buildOrderFixturePdf()).pages[0]
  assert.equal(page.images.length, 2)
  const [flat, jbig2] = page.images
  assert.equal(flat.ok, true)
  assert.equal(flat.ext, 'png')
  assert.equal(jbig2.ok, false)
  assert.equal(jbig2.ext, null)
  assert.equal(jbig2.reason, 'filter:JBIG2Decode')
  // The marker sits exactly where the figure was drawn.
  assert.equal(page.text[flat.offset], '[')
})

test('a math font without ToUnicode becomes [公式], not invented characters', () => {
  const page = extractPdf(buildOrderFixturePdf()).pages[0]
  assert.equal(page.placeholders.formula, 1)
  // Nothing from the CambriaMath run leaked into the text.
  assert.equal(page.text.includes('a^2'), false)
  // `chars` counts what a reader sees: markers and spaces are not characters.
  assert.equal(page.chars, visibleCharCount('Speed formula') + visibleCharCount('end of page'))
})

test('every page reports its own character count', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'notes/order.pdf', buildOrderFixturePdf())
  const result = ingestMaterial({ filePath: file, paths })
  assert.equal(result.pageCharCounts.length, result.pageCount)
  assert.deepEqual(result.pageCharCounts, [
    { index: 1, chars: result.pages[0].chars },
    { index: 2, chars: 0 },
  ])
  const total = result.pageCharCounts.reduce((sum, entry) => sum + entry.chars, 0)
  assert.equal(total, result.stats.chars)
  assert.equal(result.stats.avgCharsPerPage, Math.round((total / result.pageCount) * 100) / 100)
}))

test('the original file is byte-identical afterwards and is never copied', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'books/order.pdf', buildOrderFixturePdf())
  const before = fs.statSync(file)
  const hashBefore = sha256OfFile(file)

  const result = ingestMaterial({ filePath: file, paths })

  const after = fs.statSync(file)
  const hashAfter = sha256OfFile(file)
  assert.equal(hashAfter, hashBefore, 'the source bytes changed')
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeMs, before.mtimeMs, 'the source file was written to')
  assert.equal(result.sha256, hashBefore)
  assert.equal(result.sha256After, hashBefore)

  // "Registered, not copied": no file under the data dir is a copy of the book.
  const copies = listFiles(paths.dataDir).filter((candidate) => sha256OfFile(candidate) === hashBefore)
  assert.deepEqual(copies, [], `the book was copied into ${copies.join(', ')}`)
  // What *is* written: the parse cache and the extracted figure.
  assert.ok(fs.existsSync(path.join(paths.cacheDir, `${result.id}.json`)))
  assert.ok(fs.existsSync(path.join(paths.assetsDir, result.id, 'fig-001.png')))
  assert.equal(result.pages[0].images[0].url, `/study-notes/assets/${result.id}/fig-001.png`)
}))

test('an image-only PDF is reported as scanned instead of as empty success', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'books/scan.pdf', buildScannedFixturePdf(3))
  const result = ingestMaterial({ filePath: file, paths })

  assert.equal(result.pageCount, 3)
  assert.equal(result.scanned, true)
  assert.equal(result.scannedReason, 'avg-chars-below-threshold')
  assert.equal(result.textAvailable, false)
  assert.equal(result.status, 'scanned')
  assert.equal(result.avgCharsPerPage, 0)
  assert.match(result.scannedDetail, /扫描版/)
  // The figures are still usable — only the text is missing (design doc §4.2.1).
  assert.equal(result.stats.figures.found, 3)
  assert.equal(result.stats.figures.extracted, 3)
  // Every page is a placeholder, not an empty string that looks like success.
  for (const page of result.pages) {
    assert.equal(page.text, '[图]')
    assert.equal(page.chars, 0)
  }
}))

test('a scan needs both a low average and almost every page empty', () => {
  const readable = [{ text: '一二三四五' }, { text: '一二三四五' }]
  // Under the threshold, but every page has text -> a sparse deck or picture
  // book, not a scan.
  assert.equal(judgeScanned(readable, { threshold: 100 }).scanned, false)

  // A real scan: nine of ten pages carry nothing at all.
  const scan = Array.from({ length: 10 }, (_, index) => ({ text: index === 0 ? '五' : '' }))
  const verdict = judgeScanned(scan, { threshold: 50 })
  assert.equal(verdict.scanned, true)
  assert.equal(verdict.reason, 'avg-chars-below-threshold')
  assert.equal(verdict.avgCharsPerPage, 0.1)
  // Same file, threshold low enough -> not a scan.
  assert.equal(judgeScanned(scan, { threshold: 0.05 }).scanned, false)

  // Markers never count as readable characters.
  assert.equal(judgeScanned([{ text: '[图][图][公式]' }]).scanned, true)
  assert.equal(judgeScanned([]).reason, 'no-pages')
})

test('the cache is reused, and a changed file is re-parsed', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'books/order.pdf', buildOrderFixturePdf())
  const first = ingestMaterial({ filePath: file, paths })
  assert.equal(first.fromCache, false)

  const second = ingestMaterial({ filePath: file, paths })
  assert.equal(second.fromCache, true)
  assert.equal(second.pages[0].text, first.pages[0].text)

  const forced = ingestMaterial({ filePath: file, paths, force: true })
  assert.equal(forced.fromCache, false)

  // Different bytes under the same path must not hit the old cache.
  const changed = buildOrderFixturePdf()
  changed.write('trailer', changed.length - 12, 'latin1') // still a valid PDF, different bytes
  fs.writeFileSync(file, changed)
  const reParsed = ingestMaterial({ filePath: file, paths })
  assert.equal(reParsed.fromCache, false)
  assert.notEqual(reParsed.sha256, first.sha256)
}))

test('a stale cache entry is ignored when its figure file vanished', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'books/order.pdf', buildOrderFixturePdf())
  const result = ingestMaterial({ filePath: file, paths })
  fs.rmSync(path.join(paths.assetsDir, result.id, 'fig-001.png'))
  assert.equal(readCache(paths.cacheDir, result.id, result.sha256), null)
  // Re-parsing restores the figure.
  const again = ingestMaterial({ filePath: file, paths })
  assert.equal(again.fromCache, false)
  assert.ok(fs.existsSync(path.join(paths.assetsDir, result.id, 'fig-001.png')))
  // A cache written for a different hash is simply not a hit.
  writeCache(paths.cacheDir, 'unknown-id', { cacheVersion: 1, sha256: 'deadbeef', pages: [] })
  assert.equal(readCache(paths.cacheDir, 'unknown-id', 'cafebabe'), null)
}))

test('a figure on every page keeps its own file: labels are book-unique', () => withDataDir(({ root, paths }) => {
  // Regression guard for the measured defect: page-local numbering made three
  // pages' `fig-001` overwrite each other, so 3 figures left 1 file and the
  // reader showed the wrong diagram for pages 2 and 3.
  const file = writeFixture(root, 'books/three-pages.pdf', buildScannedFixturePdf(3))
  const result = ingestMaterial({ filePath: file, paths })

  const extracted = result.pages.flatMap((page) => page.images.filter((image) => image.ok))
  assert.equal(extracted.length, 3)
  assert.deepEqual(extracted.map((image) => image.label), ['fig-001', 'fig-002', 'fig-003'])

  const urls = extracted.map((image) => image.url)
  assert.equal(new Set(urls).size, 3, `figures share one URL: ${urls.join(', ')}`)
  assert.deepEqual(fs.readdirSync(path.join(paths.assetsDir, result.id)).sort(), [
    'fig-001.jpg',
    'fig-002.jpg',
    'fig-003.jpg',
  ])
  // Each page's figure is readable through its own URL.
  for (const image of extracted) {
    const relative = image.url.slice(`/study-notes/assets/${result.id}/`.length)
    assert.ok(fs.existsSync(path.join(paths.assetsDir, result.id, relative)))
  }

  const audit = auditFigures(result.pages)
  assert.equal(audit.found, 3)
  assert.equal(audit.extracted, 3)
  assert.equal(audit.distinctLabels, 3)
  assert.equal(audit.collision, false)
  assert.equal(audit.detail, null)
}))

test('figures are numbered across pages, so an undecodable one never steals a name', () => withDataDir(({ root, paths }) => {
  // Page 1 has a decodable figure and an undecodable one; page 2 has one figure.
  const file = writeFixture(root, 'books/order.pdf', buildOrderFixturePdf())
  const result = ingestMaterial({ filePath: file, paths })

  // Every figure gets a number (so a label names exactly one figure in the
  // book); only the ones we could decode get a file.
  assert.deepEqual(result.pages[0].images.map((image) => image.label), ['fig-001', 'fig-002'])
  assert.deepEqual(result.pages[1].images.map((image) => image.label), ['fig-003'])
  assert.equal(result.pages[0].images[1].ok, false)
  assert.deepEqual(fs.readdirSync(path.join(paths.assetsDir, result.id)).sort(), ['fig-001.png', 'fig-003.png'])
  const audit = auditFigures(result.pages)
  assert.equal(audit.found, 3)
  assert.equal(audit.extracted, 2)
  assert.equal(audit.collision, false)
}))

test('a cache written before the numbering fix is not served', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'books/order.pdf', buildOrderFixturePdf())
  const result = ingestMaterial({ filePath: file, paths })
  const cacheFile = path.join(paths.cacheDir, `${result.id}.json`)

  // Simulate a v1 entry: same bytes, same sha, but page-local labels and a
  // single surviving file — exactly the shape that must never be trusted again.
  const stale = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
  stale.cacheVersion = 1
  stale.pages[1].images[0].label = 'fig-001'
  stale.pages[1].images[0].url = `/study-notes/assets/${result.id}/fig-001.png`
  fs.writeFileSync(cacheFile, JSON.stringify(stale))

  assert.equal(readCache(paths.cacheDir, result.id, result.sha256), null)
  const again = ingestMaterial({ filePath: file, paths })
  assert.equal(again.fromCache, false)
  assert.ok(CACHE_VERSION > 1)
  assert.equal(auditFigures(again.pages).collision, false)
}))

test('an unsupported format is refused with a code the caller can branch on', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'books/old.doc', Buffer.from('not a pdf at all'))
  assert.throws(
    () => ingestMaterial({ filePath: file, paths }),
    (error) => error instanceof IngestError && error.code === 'unsupported-format',
  )
  assert.throws(
    () => ingestMaterial({ filePath: path.join(root, 'nope.pdf'), paths }),
    (error) => error instanceof IngestError && error.code === 'not-found',
  )
}))
