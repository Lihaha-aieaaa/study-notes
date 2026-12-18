/**
 * `src/gloss.js` — the one-line "what is this figure about".
 *
 * No model is involved on purpose: the sentence is **quoted from the page
 * around the figure** and labelled `glossSource: 'page-text'`; a page with no
 * text says so instead of inventing a reading. These tests pin exactly that
 * contract, plus the caption every figure card carries.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { GLOSS_MAX_CHARS, figureCaption, figureGloss } from '../src/gloss.js'

test('the gloss is quoted from the page text, never invented', () => {
  const pageText = '如图 3-1，函数图像是一条直线。观察可知斜率不变。'
  const gloss = figureGloss(pageText, { ordinal: 0 })
  assert.equal(gloss.glossSource, 'page-text')
  assert.equal(gloss.gloss, '如图 3-1，函数图像是一条直线。')
  // Verbatim: the sentence really is inside the source text.
  assert.ok(pageText.includes(gloss.gloss), 'gloss must be a quote, not a paraphrase')
})

test('successive figures on one page do not repeat the same sentence', () => {
  const pageText = '如图 3-1，函数图像是一条直线。观察可知斜率不变。'
  const first = figureGloss(pageText, { ordinal: 0 })
  const second = figureGloss(pageText, { ordinal: 1 })
  assert.notEqual(first.gloss, second.gloss)
  assert.equal(second.gloss, '观察可知斜率不变。')
})

test('a page with no recoverable text says so instead of pretending', () => {
  // A scanned page is nothing but placeholders — after they are stripped there
  // is no text left, which is exactly the case this branch exists for.
  for (const pageText of ['[图]\n[图]\n[公式]', '', '   ']) {
    const gloss = figureGloss(pageText)
    assert.equal(gloss.glossSource, 'none', `unexpected source for ${JSON.stringify(pageText)}`)
    assert.match(gloss.gloss, /扫描页/)
  }
})

test('placeholders never leak into the quoted sentence', () => {
  const gloss = figureGloss('Speed formula[图] end of page[图]', { ordinal: 0 })
  assert.equal(gloss.glossSource, 'page-text')
  assert.doesNotMatch(gloss.gloss, /\[(图|公式|\?)\]/)
})

test('a long sentence is trimmed at a clause boundary and marked as trimmed', () => {
  const long = `${'这一页讲的是函数的定义以及图像的变化规律，'.repeat(4)}最后一句。`
  const gloss = figureGloss(long, { ordinal: 0 })
  assert.ok(gloss.gloss.length <= GLOSS_MAX_CHARS + 1, `too long: ${gloss.gloss.length}`)
  assert.ok(gloss.gloss.endsWith('…'), `expected a trim marker: ${gloss.gloss}`)
  assert.ok(long.startsWith(gloss.gloss.slice(0, -1)), 'the kept part must still be a prefix of the source')
})

test('the caption is 书名 · P.n, with honest fallbacks', () => {
  assert.equal(figureCaption({ title: '数学八年级下册', page: 42 }), '数学八年级下册 · P.42')
  assert.equal(figureCaption({ title: '数学八年级下册', page: null }), '数学八年级下册')
  assert.equal(figureCaption({ title: null, page: 7 }), '资料 · P.7')
  assert.equal(figureCaption({}), '资料')
})
