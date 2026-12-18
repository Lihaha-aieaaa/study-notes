/**
 * Real-book ingest: the acceptance evidence, run against actual textbooks from
 * this workspace's `ChinaTextbook/` tree.
 *
 * The files are read-only inputs, not fixtures. When they are not on disk (a
 * machine that only has the plugin), every test here **skips with the reason**
 * instead of quietly passing — a skipped real-file test must never be mistaken
 * for a green one.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { ingestMaterial } from '../src/ingest/index.js'
import { inspectJpeg } from '../src/ingest/jpeg/decoder.js'
import { sha256OfFile } from '../src/ingest/registry.js'
import { ensureLayout, layout } from '../src/paths.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '../../..')
const TEXTBOOK_ROOT = path.join(REPO_ROOT, 'ChinaTextbook')

/** A text-based PDF (fonts, per-page text) and an image-only scanned one. */
const CANDIDATES = {
  text: process.env.STUDY_NOTES_SAMPLE_TEXT_PDF
    ?? '初中（五•四学制）/数学/人教版-人民教育出版社/八年级/义务教育教科书（五•四学制）·数学八年级下册.pdf',
  scanned: process.env.STUDY_NOTES_SAMPLE_SCANNED_PDF
    ?? '初中/地理图册/配套商务星图版-商务印书馆、星球地图出版社/八年级/义务教育教科书·地理图册八年级下册.pdf',
}

/**
 * @param {'text'|'scanned'} kind
 * @returns {string|null} Absolute path, or null when this machine lacks the book.
 */
function samplePdf(kind) {
  const candidate = CANDIDATES[kind]
  const absolute = path.isAbsolute(candidate) ? candidate : path.join(TEXTBOOK_ROOT, candidate)
  if (fs.existsSync(absolute)) return absolute
  if (!fs.existsSync(TEXTBOOK_ROOT)) return null
  // Fall back to any PDF whose name contains the distinguishing word.
  const wanted = kind === 'scanned' ? '地理图册' : '数学八年级下册'
  const stack = [TEXTBOOK_ROOT]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name.endsWith('.pdf') && entry.name.includes(wanted)) return full
    }
  }
  return null
}

/** Run `body` with a throwaway data directory. */
function withDataDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-real-'))
  try {
    return body({ paths: ensureLayout(layout(path.join(dir, 'data'))) })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('a real textbook yields text plus a per-page character table, and its bytes never change', (t) => {
  const file = samplePdf('text')
  if (file === null) {
    t.skip('no text-based sample PDF under ChinaTextbook/ and no STUDY_NOTES_SAMPLE_TEXT_PDF')
    return
  }
  const before = fs.statSync(file)
  const hashBefore = sha256OfFile(file)

  const result = withDataDir(({ paths }) => ingestMaterial({ filePath: file, paths }))

  // 1. text and a per-page table
  assert.ok(result.pageCount > 50, `expected a full book, got ${result.pageCount} pages`)
  assert.ok(result.stats.chars > 10_000, `expected real text, got ${result.stats.chars} characters`)
  assert.equal(result.pageCharCounts.length, result.pageCount)
  assert.equal(
    result.pageCharCounts.reduce((sum, entry) => sum + entry.chars, 0),
    result.stats.chars,
  )
  assert.ok(result.pages.some((page) => page.chars > 100), 'no page carries a paragraph of text')
  assert.ok(result.avgCharsPerPage > 50)
  assert.equal(result.scanned, false)
  assert.equal(result.textAvailable, true)

  // 2. figures came out of a text PDF too, in order, as servable URLs
  assert.ok(result.stats.figures.found > 0, 'no figures found in a textbook')
  assert.ok(result.stats.figures.extracted > 0, 'no figure could be extracted')
  const withFigure = result.pages.find((page) => page.images.some((image) => image.ok))
  const image = withFigure.images.find((entry) => entry.ok)
  assert.match(image.url, /^\/study-notes\/assets\/[0-9a-f]{16}\/fig-\d{3}\.(png|jpg|webp|gif|svg)$/)
  assert.ok(
    withFigure.text.indexOf('[图]') !== -1,
    'a page with a figure has no [图] marker in its text',
  )

  // 3. the original file is registered, not copied, and not modified
  const after = fs.statSync(file)
  assert.equal(sha256OfFile(file), hashBefore)
  assert.equal(result.sha256, hashBefore)
  assert.equal(result.sha256After, hashBefore)
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeMs, before.mtimeMs)

  // 4. metadata was picked up from the path for free
  assert.equal(result.metadata.subject, '数学')
  assert.equal(result.metadata.volume, '下册')
  assert.equal(result.metadata.semester, '第二学期')
  assert.equal(result.metadata.stage, '初中')
})

test('every shipped figure is a file a browser can actually paint', (t) => {
  const file = samplePdf('text')
  if (file === null) {
    t.skip('no text-based sample PDF under ChinaTextbook/ and no STUDY_NOTES_SAMPLE_TEXT_PDF')
    return
  }
  const result = withDataDir(({ paths }) => {
    const parsed = ingestMaterial({ filePath: file, paths })
    const bookDir = path.join(paths.assetsDir, parsed.id)
    const files = fs.existsSync(bookDir) ? fs.readdirSync(bookDir).sort() : []
    const inspected = files.map((name) => {
      const bytes = fs.readFileSync(path.join(bookDir, name))
      const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8
      return {
        name,
        isJpeg,
        components: isJpeg ? inspectJpeg(bytes).components : null,
      }
    })
    return { parsed, files, inspected }
  })

  // The measured failure this guards: a 4-component (CMYK/YCCK) JPEG is painted
  // as a near-black rectangle by browsers. Whatever we ship must not be one.
  const cmykJpegs = docsWithFourComponents(result.inspected)
  assert.deepEqual(cmykJpegs, [], `4-component JPEGs shipped to the browser: ${cmykJpegs.join(', ')}`)
  // The book's figures are mostly 4-component in the source, so a healthy parse
  // must have produced converted PNGs rather than only passing JPEGs through.
  const pngCount = result.files.filter((name) => name.endsWith('.png')).length
  const jpgCount = result.files.filter((name) => name.endsWith('.jpg')).length
  assert.ok(pngCount > 0, 'no CMYK figure was converted to PNG')
  assert.equal(pngCount + jpgCount, result.parsed.stats.figures.extracted)
  assert.equal(result.parsed.stats.figures.extracted, result.files.length)
})

/** Names of shipped files that are 4-component JPEGs. */
function docsWithFourComponents(inspected) {
  return inspected.filter((entry) => entry.isJpeg && entry.components > 3).map((entry) => entry.name)
}

test('a real scanned textbook is flagged as a scan, with no fake text', (t) => {
  const file = samplePdf('scanned')
  if (file === null) {
    t.skip('no image-only sample PDF under ChinaTextbook/ and no STUDY_NOTES_SAMPLE_SCANNED_PDF')
    return
  }
  const hashBefore = sha256OfFile(file)
  const result = withDataDir(({ paths }) => ingestMaterial({ filePath: file, paths }))

  assert.equal(result.scanned, true)
  assert.equal(result.textAvailable, false)
  assert.equal(result.status, 'scanned')
  assert.equal(result.scannedReason, 'avg-chars-below-threshold')
  assert.equal(result.avgCharsPerPage, 0)
  assert.ok(result.pageCount > 0)
  // Every page is placeholders only — no page pretends to have text.
  for (const page of result.pages) {
    assert.equal(page.chars, 0)
    assert.match(page.text, /^(\[图\])*$/)
  }
  // Figures are still usable without OCR: that is the point of the rule.
  assert.ok(result.stats.figures.extracted > 0)
  assert.equal(sha256OfFile(file), hashBefore)
})
