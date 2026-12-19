import test from 'node:test'
import assert from 'node:assert/strict'
import { findSearchMatches, mapSearchHit } from '../web/text-search.js'

test('literal search returns every non-overlapping occurrence without case sensitivity', () => {
  const result = findSearchMatches('Bloch BLOCH bloch; |x| [a+b] ff', 'bLoCh')
  assert.deepEqual(result.matches.map(x => x.start), [0, 6, 12])
  assert.deepEqual(result.matches.map(x => x.match), ['Bloch', 'BLOCH', 'bloch'])
  assert.equal(findSearchMatches('a+b aaab', 'a+b').matches.length, 1)
  assert.equal(findSearchMatches('banana', 'ana').matches.length, 1)
  assert.equal(findSearchMatches('text', '  ').matches.length, 0)
})
test('rendered fragments map the selected occurrence back to actual UTF-16 offsets', () => {
  assert.deepEqual(mapSearchHit(['Blo', 'ch BLOCH bloch'], 'bLoCh', 1), [{ index: 1, start: 3, end: 8 }])
  assert.deepEqual(mapSearchHit(['Blo', 'ch BLOCH bloch'], 'bloch', 0), [{ index: 0, start: 0, end: 3 }, { index: 1, start: 0, end: 2 }])
  assert.deepEqual(mapSearchHit(['  ﬀ\u00ad\n', '  electron  '], 'FF electron', 0), [{ index: 0, start: 2, end: 5 }, { index: 1, start: 2, end: 10 }])
  assert.deepEqual(mapSearchHit(['\ud83d\ude00边界', '条件 边界条件'], '边界条件', 1), [{ index: 1, start: 3, end: 7 }])
  assert.equal(mapSearchHit(['Bloch'], 'bloch', 1), null)
  assert.equal(mapSearchHit(['text'], '', 0), null)
})

test('one accented character split between text nodes stays whole and does not shift later hits', () => {
  const fragments = ['Cafe', '', '\u0301 xyz XYZ']
  assert.deepEqual(mapSearchHit(fragments, 'CAFÉ', 0), [
    { index: 0, start: 0, end: 4 }, { index: 2, start: 0, end: 1 },
  ])
  assert.deepEqual(mapSearchHit(fragments, 'xyz', 0), [{ index: 2, start: 2, end: 5 }])
  assert.deepEqual(mapSearchHit(fragments, 'xyz', 1), [{ index: 2, start: 6, end: 9 }])
})

test('a split Hangul syllable, PDF ligatures and line breaks preserve occurrence order', () => {
  const fragments = ['\u1100', '\u1161\nﬃ', '  가 FFI']
  const query = '가 ffi'
  assert.equal(findSearchMatches(fragments.join(''), query).matches.length, 2)
  assert.deepEqual(mapSearchHit(fragments, query, 0), [
    { index: 0, start: 0, end: 1 }, { index: 1, start: 0, end: 3 },
  ])
  assert.deepEqual(mapSearchHit(fragments, query, 1), [{ index: 2, start: 2, end: 7 }])
  assert.equal(mapSearchHit(fragments, query, 2), null)
})

test('compatibility characters that compose across graphemes use the same positions as whole-page search', () => {
  const fragments = ['ㄱ', 'ㅏ xyz']
  assert.deepEqual(mapSearchHit(fragments, '가', 0), [
    { index: 0, start: 0, end: 1 }, { index: 1, start: 0, end: 1 },
  ])
  assert.deepEqual(mapSearchHit(fragments, 'xyz', 0), [{ index: 1, start: 2, end: 5 }])
})
