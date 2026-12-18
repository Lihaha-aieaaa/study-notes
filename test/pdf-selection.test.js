import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
function functions() {
  const start = source.indexOf('    function pdfPageSelection(')
  const end = source.indexOf('    function PdfViewer(', start)
  return new Function('window', `${source.slice(start, end)}; return { pdfPageSelection, placePdfSelectionBar }`)(
    { innerWidth: 1000, innerHeight: 800 },
  )
}
function fixture() {
  const rect = { left: 600, right: 980, top: 100, bottom: 700 }
  const layer = { dataset: { pdfTextLayer: '3' } }
  const node = { nodeType: 1, closest: () => layer }
  const range = { startContainer: node, endContainer: node, startOffset: 0,
    getClientRects: () => [{ left: 720, right: 850, top: 300, bottom: 320 }] }
  const selection = { rangeCount: 1, isCollapsed: false, focusNode: node, focusOffset: 5,
    getRangeAt: () => range, toString: () => ' selected PDF text ' }
  const wrap = { contains: value => value === layer, getBoundingClientRect: () => rect }
  const button = { hidden: false }, warning = { hidden: true }
  const bar = { hidden: true, style: {}, offsetWidth: 100, offsetHeight: 34,
    offsetParent: { getBoundingClientRect: () => ({ left: 590, top: 60 }) },
    querySelector: selector => selector === 'button' ? button : warning }
  return { wrap, bar, button, warning, selection, range, layer }
}

test('PDF action sits by the released pointer and fits inside the reader at its edges', () => {
  const { placePdfSelectionBar } = functions()
  const f = fixture()
  placePdfSelectionBar(f.wrap, f.bar, f.selection, { clientX: 970, clientY: 110 })
  assert.equal(f.bar.hidden, false)
  assert.equal(f.bar.style.left, '282px', 'right edge stays eight pixels inside reader')
  assert.equal(f.bar.style.top, '58px', 'near top, place below the pointer')
  placePdfSelectionBar(f.wrap, f.bar, f.selection, { clientX: 610, clientY: 690 })
  assert.equal(f.bar.style.left, '20px')
  assert.equal(f.bar.style.top, '588px', 'near bottom, place above the pointer')
})

test('keyboard PDF selection uses its active endpoint; offscreen selection has no stale action', () => {
  const { placePdfSelectionBar } = functions()
  const f = fixture()
  placePdfSelectionBar(f.wrap, f.bar, f.selection)
  assert.equal(f.bar.hidden, false)
  assert.equal(f.bar.style.left, '130px')
  assert.equal(f.bar.style.top, '198px')
  f.range.getClientRects = () => [{ left: 720, right: 850, top: 30, bottom: 50 }]
  placePdfSelectionBar(f.wrap, f.bar, f.selection)
  assert.equal(f.bar.hidden, true)
})

test('PDF selection belongs to its material; cross-page selection remains a warning', () => {
  const { pdfPageSelection } = functions()
  const f = fixture()
  assert.deepEqual(pdfPageSelection(f.wrap, f.selection), { text: 'selected PDF text', page: 3 })
  assert.equal(pdfPageSelection({ contains: () => false }, f.selection), null)
  f.range.endContainer = { nodeType: 1, closest: () => ({ dataset: { pdfTextLayer: '4' } }) }
  assert.deepEqual(pdfPageSelection(f.wrap, f.selection), { crossPage: true })
  f.selection.isCollapsed = true
  assert.equal(pdfPageSelection(f.wrap, f.selection), null)
})

test('PDF action lifecycle: drag end, keyboard, scroll, Escape and hidden material cleanup', () => {
  const { pdfPageSelection, placePdfSelectionBar } = functions()
  const f = fixture()
  f.bar.contains = target => target === f.button
  f.wrap.addEventListener = (...args) => viewport.addEventListener(...args)
  const document = new EventTarget(), window = new EventTarget(), viewport = new EventTarget()
  window.getSelection = () => f.selection
  f.selection.removeAllRanges = () => { f.selection.isCollapsed = true }
  let cleanup
  const start = source.indexOf('      React.useEffect(() => {\n        const bar = pdfSelectionBar.current')
  const end = source.indexOf('      const addSelection =', start)
  assert.ok(start > 0 && end > start)
  const mount = visible => new Function('React', 'document', 'window', 'wrapRef', 'pdfSelectionBar',
    'props', 'url', 'mode', 'pdfPageSelection', 'placePdfSelectionBar', `const error = ''; ${source.slice(start, end)}`)(
    { useEffect(fn) { cleanup = fn() } }, document, window, { current: f.wrap }, { current: f.bar },
    { visible }, 'synthetic.pdf', 'scroll', pdfPageSelection, placePdfSelectionBar,
  )
  const dispatch = (target, name, values = {}) => {
    const event = new Event(name)
    Object.entries(values).forEach(([key, value]) => Object.defineProperty(event, key, { value }))
    target.dispatchEvent(event)
  }
  mount(true)
  dispatch(document, 'pointerdown', { button: 0, pointerType: 'mouse', target: f.layer })
  // The text-layer element itself does not start a character drag. Use a span.
  const span = { closest: () => f.layer }
  f.wrap.contains = target => target === f.layer || target === span
  dispatch(document, 'pointerdown', { button: 0, pointerType: 'mouse', target: span })
  dispatch(document, 'selectionchange')
  assert.equal(f.bar.hidden, true, 'do not cover the text during dragging')
  dispatch(document, 'pointerup', { clientX: 900, clientY: 320 })
  assert.equal(f.bar.hidden, false)
  dispatch(viewport, 'wheel')
  assert.equal(f.bar.hidden, true, 'pinch does not require React state work to dismiss')
  dispatch(document, 'selectionchange')
  assert.equal(f.bar.hidden, false, 'keyboard selection also opens the action')
  dispatch(window, 'scroll')
  assert.equal(f.bar.hidden, true)
  dispatch(document, 'selectionchange')
  dispatch(document, 'keydown', { key: 'Escape' })
  assert.equal(f.bar.hidden, true)
  assert.equal(f.selection.isCollapsed, true)
  f.selection.isCollapsed = false
  dispatch(document, 'selectionchange')
  cleanup()
  assert.equal(f.bar.hidden, true)
  dispatch(document, 'selectionchange')
  assert.equal(f.bar.hidden, true, 'switching away removes listeners')
  mount(false)
  dispatch(document, 'selectionchange')
  assert.equal(f.bar.hidden, true, 'background materials cannot open actions')
})
