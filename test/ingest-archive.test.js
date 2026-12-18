/**
 * PPTX and EPUB ingest.
 *
 * Both formats are "a zip with XML", and both fixtures deliberately put their
 * parts in an unhelpful order: the deck lists slide 2 first, the EPUB spine
 * lists chapter 2 first. Reading archive order (or `slide1.xml` first) would
 * pass a naive test and be wrong in the reader.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { extractEpub } from '../src/ingest/epub.js'
import { IngestError, ingestMaterial } from '../src/ingest/index.js'
import { extractPptx } from '../src/ingest/pptx.js'
import { ZipArchive } from '../src/ingest/zip.js'
import { ensureLayout, layout } from '../src/paths.js'
import { buildFixtureEpub, buildFixturePptx } from '../test-support/office-fixture.js'

function withDataDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-office-'))
  try {
    return body({ root: dir, paths: ensureLayout(layout(path.join(dir, 'data'))) })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function writeFixture(root, name, buffer) {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, buffer)
  return file
}

test('the zip reader resolves names and inflates both methods', () => {
  const zip = ZipArchive.open(buildFixtureEpub())
  assert.ok(zip.has('mimetype'))
  assert.equal(zip.readText('mimetype'), 'application/epub+zip')
  assert.ok(zip.has('OEBPS/chapter1.xhtml'))
  assert.equal(zip.read('OEBPS/missing.xhtml'), null)
  const png = zip.read('OEBPS/images/fig1.png')
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG')
})

test('PPTX slides come out in presentation order, not file order', () => {
  const result = extractPptx(buildFixturePptx())
  assert.equal(result.title, '几何讲义')
  assert.equal(result.pages.length, 2)
  // rId2 is listed first in `sldIdLst`, so slide2.xml is page 1.
  assert.match(result.pages[0].text, /第一章 三角形/)
  assert.match(result.pages[1].text, /勾股定理/)
})

test('PPTX keeps the formula and the picture where they were', () => {
  const page = extractPptx(buildFixturePptx()).pages[1]
  assert.equal(page.placeholders.formula, 1)
  assert.equal(page.placeholders.image, 1)
  const heading = page.text.indexOf('勾股定理')
  const formula = page.text.indexOf('[公式]')
  const figure = page.text.indexOf('[图]')
  assert.ok(heading < formula && formula < figure, page.text)
  // OMML content is never leaked as literal math text.
  assert.equal(page.text.includes('a^2+b^2'), false)
  assert.equal(page.images.length, 1)
  assert.equal(page.images[0].ok, true)
  assert.equal(page.images[0].ext, 'png')
})

test('ingesting a PPTX writes the figure and serves it over the asset prefix', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'slides/几何.pptx', buildFixturePptx())
  const result = ingestMaterial({ filePath: file, paths })
  assert.equal(result.format, 'pptx')
  assert.equal(result.unit, 'slide')
  assert.equal(result.title, '几何讲义')
  const figure = result.pages[1].images[0]
  assert.match(figure.url, new RegExp(`^/study-notes/assets/${result.id}/fig-001\\.png$`))
  const onDisk = path.join(paths.assetsDir, result.id, 'fig-001.png')
  assert.ok(fs.existsSync(onDisk))
  assert.equal(fs.readFileSync(onDisk).subarray(1, 4).toString('latin1'), 'PNG')
  // A deck with 28 + 6 characters is not a scan.
  assert.equal(result.scanned, false)
  assert.equal(result.textAvailable, true)
}))

test('EPUB chapters follow the spine, and linear="no" parts are skipped', () => {
  const result = extractEpub(buildFixtureEpub())
  assert.equal(result.title, '代数初步')
  assert.equal(result.pages.length, 2)
  assert.match(result.pages[0].text, /第二章 代数式/)
  assert.match(result.pages[1].text, /第一章 一元一次方程/)
  // The nav document is in the spine with linear="no" and must not appear.
  assert.equal(result.pages.some((page) => /目录/.test(page.name)), false)
})

test('EPUB MathML becomes [公式] and the <img> becomes [图]', () => {
  const page = extractEpub(buildFixtureEpub()).pages[1]
  assert.equal(page.placeholders.formula, 1)
  assert.equal(page.placeholders.image, 1)
  const formula = page.text.indexOf('[公式]')
  const figure = page.text.indexOf('[图]')
  assert.ok(formula !== -1 && figure !== -1 && formula < figure, page.text)
  // MathML markup (mfrac, mi) must not survive into the text.
  assert.equal(page.text.includes('mfrac'), false)
  assert.equal(page.images[0].ok, true)
  assert.equal(page.images[0].ext, 'png')
})

test('ingesting an EPUB reports chapters and per-chapter counts', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'books/代数.epub', buildFixtureEpub())
  const result = ingestMaterial({ filePath: file, paths })
  assert.equal(result.format, 'epub')
  assert.equal(result.unit, 'chapter')
  assert.equal(result.pageCount, 2)
  assert.equal(result.pageCharCounts.length, 2)
  assert.equal(result.stats.chars, result.pageCharCounts.reduce((sum, entry) => sum + entry.chars, 0))
  assert.ok(result.pages.every((page) => page.chars > 0))
}))

test('a zip that is neither a deck nor a book fails with a readable message', () => withDataDir(({ root, paths }) => {
  const file = writeFixture(root, 'books/random.epub', Buffer.from('PK\u0005\u0006' + '\u0000'.repeat(18), 'latin1'))
  assert.throws(
    () => ingestMaterial({ filePath: file, paths }),
    (error) => error instanceof IngestError && error.code === 'parse-failed' && /container\.xml|zip/i.test(error.message),
  )
}))
