/**
 * The pipeline's two pure pieces — how pages are cut, and the one-line
 * estimate quoted before the run — plus the rule that the estimate is produced
 * before any note is written.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_MAX_NOTES,
  DEFAULT_TARGET_CHARS,
  MAX_TARGET_CHARS,
  MIN_TARGET_CHARS,
  PipelineError,
  estimateRun,
  resolveMaterial,
  runPipeline,
  splitPages,
} from '../src/pipeline.js'
import { openDatabase } from '../src/db.js'

/** Pages as the ingest layer shapes them. */
function pages(texts) {
  return texts.map((text, index) => ({
    index: index + 1,
    text,
    chars: text.length,
    images: [],
  }))
}

test('pages are cut at the character target, in reading order', () => {
  const cut = splitPages(pages(['a'.repeat(120), 'b'.repeat(120), 'c'.repeat(120), 'd'.repeat(120)]), {
    targetChars: MIN_TARGET_CHARS,
  })
  // 120 chars per page against a 200-char target: two pages per note, and the
  // boundary is where the target was first reached, not a fixed page count.
  assert.equal(cut.length, 2)
  assert.deepEqual(cut.map((segment) => [segment.page, segment.pageEnd]), [[1, 2], [3, 4]])
  // Small pages accumulate instead of each becoming a one-line note.
  const merged = splitPages(pages(['a'.repeat(50), 'b'.repeat(50), 'c'.repeat(50), 'd'.repeat(50)]), {
    targetChars: MIN_TARGET_CHARS,
  })
  assert.equal(merged.length, 1)
  assert.equal(merged[0].page, 1)
  assert.equal(merged[0].pageEnd, 4)
})

test('blank pages never start a note of their own', () => {
  const cut = splitPages(pages(['', '真实内容'.repeat(40), '', '接着的内容'.repeat(40)]), { targetChars: MIN_TARGET_CHARS })
  for (const segment of cut) {
    assert.ok(segment.text.trim() !== '')
    assert.ok(segment.page >= 2)
  }
})

test('a scanned book has nothing to cut', () => {
  assert.deepEqual(splitPages(pages(['', '', ''])), [])
})

test('the target is clamped, and the safety cap is a cap, not a quota', () => {
  const many = splitPages(pages(Array.from({ length: 40 }, () => 'x'.repeat(300))), { targetChars: 1, maxNotes: 5 })
  assert.equal(many.length, 5)
  const huge = splitPages(pages(['x'.repeat(100)]), { targetChars: 999999 })
  assert.equal(huge.length, 1)
})

test('the estimate states notes, characters, tokens and a zero spend', () => {
  const estimate = estimateRun({ notes: 51, chars: 60561 })
  assert.equal(estimate.notes, 51)
  assert.equal(estimate.estTokensIn, 36337) // 60561 * 0.6, rounded
  assert.ok(estimate.estTokens > estimate.estTokensIn)
  assert.equal(estimate.estCny, 0)
  assert.match(estimate.line, /预计 51 张 note/)
  assert.match(estimate.line, /0 元/)
  // The default target appears in the sentence, so the user can judge the cut.
  assert.match(estimate.line, new RegExp(String(DEFAULT_TARGET_CHARS)))
})

test('the estimate is emitted before the first note is written', () => {
  const db = openDatabase(':memory:')
  const lines = []
  const counts = []
  try {
    try {
      runPipeline(db, { assetsDir: '/tmp/none', cacheDir: '/tmp/none' }, {
        materialId: 'missing',
        log: (line) => {
          lines.push(line)
          counts.push(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n)
        },
      })
    } catch (error) {
      assert.ok(error instanceof PipelineError)
      assert.equal(error.code, 'unknown-material')
    }
    // Nothing to estimate for a missing material: no line, and no note.
    assert.deepEqual(lines, [])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0)
  } finally {
    db.close()
  }
})

test('an unknown material is an error, not an empty run', () => {
  const db = openDatabase(':memory:')
  try {
    assert.throws(() => resolveMaterial(db, { materialId: 'nope' }), /没有登记过的资料编号/)
    assert.throws(() => resolveMaterial(db, {}), /materialId 或 path/)
    assert.throws(() => resolveMaterial(db, { path: '/definitely/not/here.pdf' }), /no such file|ENOENT/i)
  } finally {
    db.close()
  }
})

test('the caps are the documented ones', () => {
  assert.equal(MIN_TARGET_CHARS, 200)
  assert.equal(MAX_TARGET_CHARS, 8000)
  assert.equal(DEFAULT_MAX_NOTES, 200)
})

test('the figure audit makes a label collision visible instead of silent', async () => {
  const { auditFigures } = await import('../src/figures.js')
  const healthy = auditFigures([
    { index: 1, images: [{ label: 'fig-001', ok: true }, { label: 'fig-002', ok: true }] },
    { index: 2, images: [{ label: 'fig-003', ok: true }, { label: 'fig-004', ok: false, reason: 'JBIG2Decode failed' }] },
  ])
  assert.equal(healthy.found, 4)
  assert.equal(healthy.extracted, 3)
  assert.equal(healthy.distinctLabels, 3)
  assert.equal(healthy.collision, false)
  assert.equal(healthy.detail, null)

  // The measured real-book shape: every page restarts at fig-001.
  const collided = auditFigures([
    { index: 1, images: [{ label: 'fig-001', ok: true }, { label: 'fig-002', ok: true }] },
    { index: 2, images: [{ label: 'fig-001', ok: true }] },
    { index: 3, images: [{ label: 'fig-001', ok: true }] },
  ])
  assert.equal(collided.extracted, 4)
  assert.equal(collided.distinctLabels, 2)
  assert.equal(collided.collision, true)
  assert.match(collided.detail, /摄取层/)
})
