/**
 * `src/figure-cards.js` — the join between `notes.images` (references only)
 * and the material payload (page, caption, gloss, URL).
 *
 * These are the minimal direct cases: empty/invalid input, the two degraded
 * paths (no material row, material that cannot be opened), the normal path on a
 * real parsed fixture, and the cross-page label case that reports
 * `pageSource: 'first-match'` instead of pretending the mapping is exact.
 *
 * Not covered here: `collision: true`, which can only happen if figure numbering
 * regresses to per-page (the state the ingest layer fixed on 2026-11-08). It
 * needs a hand-written stale cache to reach; the audit in `src/figures.js` is
 * the regression signal for that condition.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { openDatabase } from '../src/db.js'
import { figureCardsFor } from '../src/figure-cards.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { createNote } from '../src/notes.js'
import { ensureLayout, layout } from '../src/paths.js'
import { buildOrderFixturePdf } from '../test-support/pdf-fixture.js'

/** Temp layout + database, awaited so async bodies finish before cleanup. */
async function withHarness(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-figure-cards-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  try {
    return await body({ dir, paths, db })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** A note carrying figure references, as the note layer stores them. */
function noteWith(db, { images, materialId = null, page = 1, pageEnd = null }) {
  return createNote(db, {
    title: '带图的笔记',
    body: '正文',
    images,
    // A single-page anchor: the note layer normalises `page`/`pageEnd` as a
    // range, so an explicit end of 1 would clamp a page-3 note back to 1.
    source: { materialId, page, pageEnd: pageEnd ?? page },
  })
}

test('a note without figures has no cards, and junk references are dropped', () => {
  const db = openDatabase(':memory:')
  try {
    assert.deepEqual(figureCardsFor(db, {}, noteWith(db, { images: [] })), [])
    const junk = noteWith(db, { images: ['../../etc/passwd.png', 'not-a-ref', 'a/b/c.png'] })
    assert.deepEqual(figureCardsFor(db, {}, junk), [])
  } finally {
    db.close()
  }
})

test('without a material row the card still renders, and says what is missing', async () => {
  await withHarness(async ({ db }) => {
    const note = noteWith(db, { images: ['3f9c0b1d2e4f5a6b/fig-001.jpg'], page: 3 })
    const [card] = figureCardsFor(db, {}, note)
    assert.equal(card.url, '/study-notes/assets/3f9c0b1d2e4f5a6b/fig-001.jpg')
    assert.equal(card.caption, '资料 · P.3')
    assert.equal(card.glossSource, 'none')
    assert.equal(card.pageSource, 'none')
    assert.match(card.gloss, /登记已经被删掉/)
  })
})

test('a material that cannot be opened degrades to a readable card', async () => {
  await withHarness(async ({ db, paths }) => {
    // An id-shaped reference that is not in the registry at all.
    const note = noteWith(db, { images: ['ff00ff00ff00ff00/fig-001.jpg'], materialId: 'ff00ff00ff00ff00' })
    const [card] = figureCardsFor(db, paths, note)
    assert.equal(card.glossSource, 'none')
    assert.match(card.gloss, /资料现在打不开/)
    assert.equal(card.pageSource, 'none')
  })
})

test('a real parsed figure becomes a card with its page, caption and quoted gloss', async () => {
  await withHarness(async ({ dir, db, paths }) => {
    const file = path.join(dir, '物理', '选择性必修第二册.pdf')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buildOrderFixturePdf())
    const material = registerMaterial(db, file)

    // Page 1 of the fixture carries the decodable PNG figure (fig-001).
    const note = noteWith(db, { images: [`${material.id}/fig-001.png`], materialId: material.id, page: 1 })
    const cards = figureCardsFor(db, paths, note)
    assert.equal(cards.length, 1)
    const [card] = cards
    assert.equal(card.ref, `${material.id}/fig-001.png`)
    assert.match(card.url, new RegExp(`^/study-notes/assets/${material.id}/fig-001\\.png$`))
    assert.equal(card.page, 1)
    assert.match(card.caption, /P\.1$/)
    assert.equal(card.pageSource, 'note-source')
    assert.equal(card.collision, false)
    assert.ok(card.gloss.length > 0, 'a card without a gloss is a plain image, not teaching material')
    assert.ok(['page-text', 'none'].includes(card.glossSource))
  })
})

test('a label that lives on another page is reported as first-match, not as exact', async () => {
  await withHarness(async ({ dir, db, paths }) => {
    const file = path.join(dir, '物理', '选择性必修第二册.pdf')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, buildOrderFixturePdf())
    const material = registerMaterial(db, file)

    // fig-003 is the figure on page 2 of the fixture; the note says page 1, so
    // the only match is off-page and the card must admit it.
    const note = noteWith(db, { images: [`${material.id}/fig-003.png`], materialId: material.id, page: 1 })
    const [card] = figureCardsFor(db, paths, note)
    assert.equal(card.pageSource, 'first-match')
    assert.equal(card.page, 2)
    assert.equal(card.collision, false)
    assert.match(card.caption, /P\.2$/)
  })
})
