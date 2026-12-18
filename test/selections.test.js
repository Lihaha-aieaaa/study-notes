/**
 * The selection store: every live selection with an id the model can pass, and
 * the failure the design fixes word for word — 「选区已失效，请重新框选」.
 *
 * Since t25 (2026-11-08) a second selection **adds** to the store instead of
 * replacing the first: 「每段各建一张 note」 means the model calls
 * `study_note_create` once per segment id, so every one of those ids has to
 * resolve. The replacement semantics this file used to pin belonged to the
 * single-selection era and are what the user asked us to remove.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_SELECTION_TTL_MS,
  SELECTION_EXPIRED_MESSAGE,
  SelectionExpiredError,
  createSelectionStore,
} from '../src/selections.js'

/** A store with a controllable clock. */
function storeWithClock() {
  let clock = 1_000_000
  const store = createSelectionStore({ now: () => clock, randomId: () => `s-${++store.counter}` })
  store.counter = 0
  return { store, advance: (ms) => { clock += ms }, now: () => clock }
}

test('the contract wording is exactly what the design fixes', () => {
  assert.equal(SELECTION_EXPIRED_MESSAGE, '选区已失效，请重新框选')
  assert.equal(new SelectionExpiredError().message, '选区已失效，请重新框选')
  assert.equal(new SelectionExpiredError().code, 'selection-expired')
})

test('a recorded selection can be read back by id and by "current"', () => {
  const { store } = storeWithClock()
  const saved = store.put({
    text: '感应电动势 $\\varepsilon = -d\\Phi/dt$',
    title: '物理 选择性必修第二册',
    materialId: '3f9c0b1d2e4f5a6b',
    page: 42,
    pageEnd: 43,
    paraStart: 2,
    paraEnd: 3,
    blocks: 2,
    images: ['3f9c0b1d2e4f5a6b/fig-001.jpg', '/study-notes/assets/3f9c0b1d2e4f5a6b/fig-001.jpg'],
  })
  assert.equal(saved.id, 's-1')
  assert.equal(saved.chars, 28) // whitespace does not count
  assert.deepEqual(saved.images, [
    { ref: '3f9c0b1d2e4f5a6b/fig-001.jpg', url: '/study-notes/assets/3f9c0b1d2e4f5a6b/fig-001.jpg' },
  ])
  assert.equal(store.require('s-1').page, 42)
  assert.equal(store.require().id, 's-1', 'no id means the current selection')
  assert.equal(store.peek().id, 's-1')
  assert.equal(store.ttlMs, DEFAULT_SELECTION_TTL_MS)
})

test('an invalid id fails with the contract message and never returns an older selection', () => {
  const { store } = storeWithClock()
  store.put({ text: 'first' })
  assert.throws(() => store.require('s-999'), new RegExp(SELECTION_EXPIRED_MESSAGE))
  assert.throws(() => store.require('s-999'), SelectionExpiredError)
})

test('no selection at all is an expired selection, not an empty one', () => {
  const { store } = storeWithClock()
  assert.throws(() => store.require(), /选区已失效，请重新框选/)
  assert.equal(store.peek(), null)
})

test('a second selection adds to the store: both ids keep working', () => {
  const { store } = storeWithClock()
  const first = store.put({ text: '第一段' })
  const second = store.put({ text: '第二段' })
  assert.notEqual(first.id, second.id)
  // The whole point of multi-segment: N segments, N ids, N notes.
  assert.equal(store.require(first.id).text, '第一段')
  assert.equal(store.require(second.id).text, '第二段')
  // No id still means "the newest one" (the design's 当前选区).
  assert.equal(store.require().id, second.id)
  assert.equal(store.peek().id, second.id)
  // The chip list reads them newest first.
  assert.deepEqual(store.list().map((entry) => entry.id), [second.id, first.id])
})

test('expiry is per entry: an old segment dies while the new one stays', () => {
  const { store, advance } = storeWithClock()
  const old = store.put({ text: '早的那段' })
  advance(DEFAULT_SELECTION_TTL_MS - 1000)
  const recent = store.put({ text: '刚框的那段' })
  advance(2000) // the first one is now past its own TTL, the second is not
  assert.throws(() => store.require(old.id), /选区已失效，请重新框选/)
  assert.equal(store.require(recent.id).text, '刚框的那段')
  assert.deepEqual(store.list().map((entry) => entry.id), [recent.id])
})

test('clearing one id leaves the others, and no id clears them all', () => {
  const { store } = storeWithClock()
  const first = store.put({ text: '甲' })
  const second = store.put({ text: '乙' })
  assert.equal(store.clear('s-nope'), false)
  assert.equal(store.clear(first.id), true)
  assert.equal(store.require(second.id).text, '乙')
  assert.throws(() => store.require(first.id), /选区已失效，请重新框选/)
  assert.equal(store.clear(), true)
  assert.equal(store.peek(), null)
  assert.equal(store.list().length, 0)
})

test('a selection expires after its time to live', () => {
  const { store, advance } = storeWithClock()
  const saved = store.put({ text: '会过期的选区' })
  advance(DEFAULT_SELECTION_TTL_MS + 1)
  assert.equal(store.peek(), null)
  assert.throws(() => store.require(saved.id), /选区已失效，请重新框选/)
})

test('clearing is explicit, and clearing a stale id changes nothing', () => {
  const { store } = storeWithClock()
  const saved = store.put({ text: '要清的' })
  assert.equal(store.clear('s-nope'), false)
  assert.equal(store.peek().id, saved.id)
  assert.equal(store.clear(saved.id), true)
  assert.equal(store.peek(), null)
  assert.throws(() => store.require(saved.id), /选区已失效，请重新框选/)
})

test('a selection needs text or a figure, and figures are normalised', () => {
  const { store } = storeWithClock()
  assert.throws(() => store.put({ text: '   ' }), /needs text or at least one figure/)
  const saved = store.put({ text: '', images: ['book-1/fig-002.PNG', '../../etc/passwd.png', 'notes.txt'] })
  assert.deepEqual(saved.images.map((image) => image.ref), ['book-1/fig-002.PNG'])
})

test('stored selections are copies, not live handles', () => {
  const { store } = storeWithClock()
  const saved = store.put({ text: 'a', images: ['book-1/fig-001.jpg'] })
  saved.images[0].ref = 'hacked'
  assert.equal(store.require().images[0].ref, 'book-1/fig-001.jpg')
})
