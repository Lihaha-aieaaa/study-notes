import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const settle = () => new Promise(resolve => setImmediate(resolve))

function rasterHelpers() {
  const start = source.indexOf('    const PDF_NEAR_PAGE_RADIUS')
  const end = source.indexOf('    let pdfModuleFlight', start)
  return new Function('PDF_BITMAP_MAX_EDGE', `${source.slice(start, end)}
    return { bitmapSize: typeof pdfBitmapSize === 'function' ? pdfBitmapSize : null,
      viewport: typeof pdfRasterWindow === 'function' ? pdfRasterWindow : null,
      queue: typeof createPdfRasterQueue === 'function' ? createPdfRasterQueue : null }`)(4096)
}

test('PDF schedules the visible pages, both adjacent pages, and one screen in the scroll direction', () => {
  const { viewport } = rasterHelpers()
  assert.ok(viewport, 'the raster window must depend on viewport geometry')
  const edges = number => ({ top: (number - 1) * 100, bottom: number * 100 })
  const plan = direction => viewport({ pages: 20, top: 450, bottom: 810, edges, direction })
  assert.deepEqual(plan(1), { visible: [5, 6, 7, 8, 9], ahead: [10, 4, 11, 12] })
  assert.deepEqual(plan(-1), { visible: [5, 6, 7, 8, 9], ahead: [4, 10, 3, 2, 1] })
})

test('PDF prefetch uses spare bitmap capacity in either scroll direction', () => {
  const { viewport } = rasterHelpers()
  const edges = number => ({ top: (number - 1) * 100, bottom: number * 100 })
  const plan = (direction, cachedPages) => viewport({ pages: 16, top: 650, bottom: 870, edges, direction, cachedPages })
  assert.deepEqual(plan(1, 8), { visible: [7, 8, 9], ahead: [10, 6, 11, 12, 13] })
  assert.deepEqual(plan(-1, 8), { visible: [7, 8, 9], ahead: [6, 10, 5, 4, 3] })
  assert.deepEqual(plan(1, 100).ahead, [10, 6, 11, 12, 13, 14, 15, 16])
  assert.deepEqual(plan(-1, 100).ahead, [6, 10, 5, 4, 3, 2, 1])
  assert.deepEqual(plan(1, 2).ahead, [10, 6, 11], 'keep the adjacent pages and screen when bitmaps are large')
})

test('PDF bitmap allocation scales with device pixel ratio and caps the long edge', () => {
  const { bitmapSize } = rasterHelpers()
  assert.deepEqual(bitmapSize(768, 432, 1), { width: 768, height: 432, factor: 1 })
  assert.deepEqual(bitmapSize(768, 432, 2), { width: 1536, height: 864, factor: 2 })
  assert.deepEqual(bitmapSize(4096, 2048, 3), { width: 4096, height: 2048, factor: 1 })
})

test('a promoted PDF prefetch finishes once and evicts distant cached pixels before visible pages', async () => {
  const { queue } = rasterHelpers()
  assert.ok(queue, 'foreground and prefetch must share a render queue')
  const pending = { frame: null, idle: null }
  const schedule = (kind, fn) => {
    pending[kind] = fn
    return () => { pending[kind] = null }
  }
  const raster = queue(fn => schedule('frame', fn), fn => schedule('idle', fn), 100)
  const paint = [], evicted = []
  raster.setWindow([5, 6], [7])
  raster.enqueue(7, () => { paint.push(7); return new Promise(resolve => { finish = resolve }) })
  raster.enqueue(6, async () => { paint.push(6) })
  raster.enqueue(5, async () => { paint.push(5) })
  pending.frame()
  await settle()
  pending.frame()
  await settle()
  assert.deepEqual(paint, [5, 6])
  let finish
  pending.idle()
  raster.setWindow([6, 7], [8])
  raster.enqueue(8, async () => { paint.push(8) })
  assert.deepEqual(paint, [5, 6, 7], 'promotion does not enqueue a second rendering')
  finish()
  await settle()
  pending.idle()
  await settle()
  assert.deepEqual(paint, [5, 6, 7, 8])
  raster.remember(5, 30, () => evicted.push(5))
  raster.remember(6, 30, () => evicted.push(6))
  raster.remember(7, 30, () => evicted.push(7))
  raster.remember(9, 30, () => evicted.push(9))
  assert.deepEqual(evicted, [9])
  raster.remember(8, 30, () => evicted.push(8))
  assert.deepEqual(evicted, [9], 'both immediate neighbors remain reusable')
  raster.remember(4, 30, () => evicted.push(4))
  assert.deepEqual(evicted, [9, 4], 'extra capacity is reserved for only the immediate neighbors')
  raster.setWindow([], [])
  assert.deepEqual(evicted.slice(2).sort((a, b) => a - b), [5, 6, 7, 8], 'hidden reader releases every bitmap')
})

test('a canceled PDF request cannot block a far jump while page data is still pending', async () => {
  const { queue } = rasterHelpers()
  let frame, finish
  const schedule = fn => { frame = fn; return () => { frame = null } }
  const raster = queue(schedule, schedule)
  const painted = []
  raster.setWindow([3], [4])
  const stop = raster.enqueue(3, () => new Promise(resolve => { finish = resolve }))
  frame()
  raster.setWindow([27], [])
  stop()
  raster.enqueue(27, async () => { painted.push(27) })
  frame()
  await settle()
  assert.deepEqual(painted, [27])
  finish()
  await settle()
  assert.deepEqual(painted, [27])
})

test('PDF raster effects reuse a decoded page and release it on eviction or hide without losing page geometry', async () => {
  const page = source.indexOf('    function PdfPage(')
  const helpers = source.slice(source.indexOf('    function releasePdfImage('), page)
  const start = source.indexOf('      React.useEffect(() => {', page)
  const end = source.indexOf('      React.useEffect(() => {', start + 1)
  const runRaster = new Function('React', 'props', 'bitmapHostRef', 'lastPaint', 'document', 'URL', 'pdfBitmapSize',
    'setFailed', 'renderEnabled', 'setEvicted', 'pdfChromiumVersion', helpers + source.slice(start, end))
  const host = { style: {}, firstElementChild: null, replaceChildren(child) { this.firstElementChild = child } }
  const blobs = new Map()
  let serial = 0, renders = 0
  const urls = {
    createObjectURL(blob) { const url = 'blob:fixture-' + ++serial; blobs.set(url, blob); return url },
    revokeObjectURL(url) { assert.ok(blobs.delete(url)) },
  }
  const document = { createElement(tag) {
    if (tag === 'canvas') return { getContext: () => ({}), toBlob(fn) { fn({ width: this.width, height: this.height }) } }
    assert.equal(tag, 'img')
    return { style: {}, setAttribute() {}, decode: async function () {
      const blob = blobs.get(this.src)
      this.naturalWidth = blob.width
      this.naturalHeight = blob.height
    }, remove() { if (host.firstElementChild === this) host.firstElementChild = null } }
  } }
  const doc = { getPage: async () => ({
    getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
    render() { renders++; return { promise: Promise.resolve(), cancel() {} } },
  }) }
  const lastPaint = { current: null }, evictions = []
  const rasterQueue = {
    enqueue(number, paint) { void paint(); return () => {} },
    remember(number, pixels, release) { evictions.push({ pixels, release }) },
  }
  async function mount(options = {}) {
    let cleanup
    const props = { doc, number: 15, scale: 1.2, dpr: 1, retain: true, enabled: true, rasterQueue, ...options }
    runRaster({ useEffect: fn => { cleanup = fn() } }, props, { current: host }, lastPaint,
      document, urls, rasterHelpers().bitmapSize, assert.fail, props.enabled, () => {}, () => 152)
    await settle()
    cleanup?.()
  }
  await mount()
  const first = host.firstElementChild
  await mount({ enabled: false })
  await mount()
  assert.equal(host.firstElementChild, first)
  assert.equal(renders, 1, 'moving away and back keeps the decoded bitmap')
  await mount({ dpr: 2 })
  const second = host.firstElementChild
  assert.equal(renders, 2)
  assert.deepEqual([second.naturalWidth, second.naturalHeight], [1440, 1920])
  assert.equal(evictions[1].pixels, 1440 * 1920, 'cache accounts for decoded pixels')
  assert.equal(blobs.has(first.src), false)
  evictions[0].release()
  assert.equal(host.firstElementChild, second, 'obsolete eviction cannot clear the newer image')
  await mount({ dpr: 2 })
  assert.equal(renders, 2)
  evictions[1].release()
  assert.equal(host.firstElementChild, null)
  assert.equal(blobs.size, 0)
  await mount({ dpr: 2 })
  assert.equal(renders, 3, 'returning to an evicted page paints it again')
  await mount({ retain: false, enabled: false })
  assert.equal(host.firstElementChild, null)
  assert.equal(blobs.size, 0)
  assert.deepEqual([host.style.width, host.style.height], ['600px', '800px'], 'mixed page geometry survives release')
  await mount({ dpr: 2 })
  assert.equal(renders, 4)
  assert.equal(blobs.size, 1)
  assert.ok(host.firstElementChild, 'returning to the reader restores the page')
})

test('PDF title and reader share metadata without fetching extracted book text', async () => {
  const start = source.indexOf('    let readerMetadataFlight')
  assert.ok(start >= 0, 'PDF startup needs a shared metadata lookup')
  const end = source.indexOf('    function ReaderTab(', start)
  const calls = []
  const material = { id: 'pdf', format: 'pdf', title: '合成讲义' }
  const load = new Function('getJson', `${source.slice(start, end)}; return loadReaderMaterial`)(async url => {
    calls.push(url)
    return { materials: [material] }
  })
  assert.deepEqual(await Promise.all([load('pdf'), load('pdf')]), [{ material }, { material }])
  assert.deepEqual(calls, ['/study-notes/material'])
})

test('the text-reading iframe waits for a bound material format to resolve', () => {
  const start = source.indexOf('    function ReaderTab(')
  const end = source.indexOf('    function NotesTab(', start)
  const reader = source.slice(start, end)
  assert.match(reader, /const loadingMaterial = target\.materialId !== null && material\?\.id !== target\.materialId/)
  assert.match(reader, /: loadingMaterial \? null : h\('iframe'/)
})

test('PDF retains both immediate neighbors when full-size pages exceed the usual cache budget', () => {
  const { queue } = rasterHelpers()
  const raster = queue(assert.fail, assert.fail, 64)
  const released = []
  raster.setWindow([9], [10, 8, 11])
  for (const page of [9, 10, 8, 11]) raster.remember(page, 36, () => released.push(page))
  assert.deepEqual(released, [11], 'the next and previous 36 MiB pages remain reusable')
  raster.setWindow([10], [11, 9])
  assert.deepEqual(released, [11, 8], 'former neighbors stop using the extra capacity')
  raster.setWindow([], [])
  assert.deepEqual(released.toSorted((left, right) => left - right), [8, 9, 10, 11])
})

test('the PDF raster plan prioritizes nearby pages on both sides for reversals', () => {
  const { viewport } = rasterHelpers()
  const edges = number => ({ top: (number - 1) * 100, bottom: number * 100 })
  const plan = direction => viewport({ pages: 24, top: 805, bottom: 890, edges, direction, cachedPages: 2 })
  assert.deepEqual(plan(1), { visible: [9], ahead: [10, 8] })
  assert.deepEqual(plan(-1), { visible: [9], ahead: [8, 10] })
})

test('unpainted and failed PDF pages keep a visible, full-sized page slot', () => {
  assert.match(source, /\.sn-pdf-scroll \[data-pdf-page-frame\] \{ background: var\(--sn-pdf-placeholder\); \}/)
  const start = source.indexOf('    function PdfPage(')
  const end = source.indexOf('    function pdfPageSelection(', start)
  const create = new Function('React', 'h', `${source.slice(start, end)}\nreturn PdfPage`)
  const h = (tag, props, ...children) => ({ tag, props, children })
  const size = { width: 1920, height: 1080 }
  for (const failed of ['', 'render interrupted']) {
    const states = [0, failed, false]
    const PdfPage = create({
      useRef: () => ({ current: null }),
      useState: () => [states.shift(), () => {}],
      useEffect() {},
    }, h)
    const frame = PdfPage({ number: 6, pageSize: size })
    assert.equal(frame.props['data-pdf-page-frame'], '6')
    const host = frame.children[0]
    assert.equal(host.tag, 'div')
    assert.deepEqual(host.children, [], 'an unfinished page reserves space without publishing an image')
    assert.deepEqual([host.props.style.width, host.props.style.height], [size.width, size.height])
    const error = frame.children.find(child => child?.props['data-pdf-page-error'] === '6')
    if (failed) assert.equal(error?.props.style.position, 'absolute')
    else assert.equal(error, undefined)
  }
})

test('PDF text runs remain detached until the page is ready and cancellation cannot publish stale text', async () => {
  const start = source.indexOf('    function PdfPage(')
  const end = source.indexOf('    function pdfPageSelection(', start)
  const create = new Function('React', 'h', 'document', 'loadPdfjs', `${source.slice(start, end)}\nreturn PdfPage`)
  function element() {
    return { dataset: {}, style: { setProperty() {} }, children: [], setAttribute() {},
      append(child) { this.children.push(child) }, replaceChildren(...children) { this.children = children } }
  }
  const doc = { createElement: element }
  const view = { getViewport: () => ({ scale: 1 }), streamTextContent: () => ({}) }
  for (const cancel of [false, true]) {
    const host = element(), effects = [], runs = [], mounted = []
    class TextLayer {
      constructor({ container }) { this.container = container; runs.push(this) }
      render() {
        this.container.append(element())
        return new Promise(resolve => { this.finish = resolve })
      }
      cancel() { this.cancelled = true }
    }
    const PdfPage = create({
      useRef: () => ({ current: null }), useState: value => [value, () => {}],
      useEffect: effect => effects.push(effect),
    }, (tag, props, ...children) => ({ tag, props, children }), doc, () => Promise.resolve({ TextLayer }))
    const page = PdfPage({ doc: { getPage: async () => view }, number: 4, selectable: true, pageSize: {} })
    page.children.at(-1).props.ref.current = host
    for (const effect of effects) mounted.push(effect())
    await settle()
    assert.equal(runs.length, 1)
    assert.deepEqual(host.children, [], 'streaming one text run must not mutate the live layer')
    if (cancel) mounted.forEach(stop => stop?.())
    runs[0].finish()
    await settle()
    if (cancel) {
      assert.equal(runs[0].cancelled, true)
      assert.deepEqual(host.children, [])
    } else {
      assert.deepEqual(host.children, [runs[0].container])
      assert.equal(host.children[0].dataset.pdfTextReady, 'true')
      assert.equal(host.children[0].dataset.pdfTextLayer, '4')
      mounted.forEach(stop => stop?.())
      assert.deepEqual(host.children, [])
    }
  }
})
