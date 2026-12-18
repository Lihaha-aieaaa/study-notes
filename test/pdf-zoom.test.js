import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('a PDF fits the viewport before its first raster, once per viewer', () => {
  const helper = source.slice(source.indexOf('    function pdfFitScale('), source.indexOf('    function pdfBitmapSize('))
  const start = source.indexOf('      const fitInitialPdf =')
  const effect = source.slice(start, source.indexOf('      const readRasterWindow', start))
  const setup = new Function('React', 'fitOnOpen', 'pdfDoc', 'props', 'wrapRef', 'pageSize',
    'setScale', 'setPdfRasterScale', 'setFitOnOpen', 'PDF_MIN_SCALE', 'PDF_MAX_SCALE', helper + effect)
  let fitOnOpen = true
  const zoom = []
  const raster = []
  const layout = (width, visible, pdfDoc = {}) => setup(
    { useCallback: callback => callback, useLayoutEffect: run => run() }, fitOnOpen, pdfDoc, { visible },
    { current: { clientWidth: width } }, { width: 960 },
    value => zoom.push(value), value => raster.push(value), value => { fitOnOpen = value }, 0.4, 4,
  )
  layout(624, true, null)
  layout(624, false)
  layout(0, true)
  assert.deepEqual(zoom, [])
  layout(624, true)
  assert.deepEqual(zoom, [0.625])
  assert.deepEqual(raster, zoom, 'the first bitmap uses the fitted scale without a timer')
  layout(984, true)
  assert.deepEqual(zoom, [0.625], 'later resizes leave zoom under user control')
  assert.match(source, /const rasterSettled = [^\n]+ && !fitOnOpen/)
  assert.match(source, /if \(fitOnOpen \|\| pdfDoc === null \|\| pages === 0/)
})

test('a pinch accumulates every input without relaying out the document between inputs', () => {
  const start = source.indexOf('      const pdfZoomAnchor =')
  const end = source.indexOf('      const fitWidth =', start)
  const refs = [{current:null}, {current:null}], frames = new Map(), timers = new Map()
  const pages = {style:{},getBoundingClientRect:()=>({left:100,top:-4000})}, label = {textContent:''}
  const frame = {getBoundingClientRect:()=>({left:100,top:50,width:720,height:960})}
  const wrap = {clientTop:0,clientLeft:0,clientWidth:500,clientHeight:600,scrollTop:4050,scrollLeft:0,
    getBoundingClientRect:()=>({left:100,top:50}),querySelector:()=>pages,parentElement:{querySelector:()=>label}}
  const pageRefs={current:new Map([[6,{hidden:false,querySelector:()=>frame}]])}
  let scale=1.2,raster=1.2,zooming=false,refIndex=0,id=0,effects=[],cleanup
  const window = {requestAnimationFrame(fn){frames.set(++id,fn);return id},cancelAnimationFrame(i){frames.delete(i)},
    setTimeout(fn){timers.set(++id,fn);return id},clearTimeout(i){timers.delete(i)}}
  const build = new Function('React','window','wrapRef','pageRefs','page','scale','setScale','setPdfRasterScale',
    'navigatedScrollTop','PDF_MIN_SCALE','PDF_MAX_SCALE','PDF_ZOOM_DRAW_DELAY','error',
    `const props = {visible:true};${source.slice(start,end)};return {onWheel,changePdfScale,finishPdfPinch}`)
  const render = () => {
    refIndex=0;effects=[]
    const result=build({useRef:()=>refs[refIndex++],useState:()=>[zooming,v=>{zooming=v}],
      useLayoutEffect:fn=>effects.push(fn),useEffect:(fn,deps)=>{if(deps.length===0)cleanup=fn()}},window,{current:wrap},pageRefs,6,scale,v=>{scale=v},
      v=>{raster=v},{current:null},.4,4,400,'')
    effects.forEach(fn=>fn());return result
  }
  const handlers=render()
  const wheel = deltaY => handlers.onWheel({ctrlKey:true,deltaY,clientX:350,clientY:350,preventDefault(){}})
  for(let n=0;n<40;n++) wheel(-1)
  assert.equal(scale,1.2,'pinch inputs must not trigger document-wide layout commits')
  assert.equal(frames.size,1,'coalesce preview writes to a single animation frame')
  for(const [i,fn] of frames){frames.delete(i);fn()}
  assert.match(pages.style.transform,/scale\(/,'preview uses a compositor transform')
  assert.equal(label.textContent,'179%','no input delta may be dropped before React commits')
  assert.equal(timers.size,1)
  for(const [i,fn] of timers){timers.delete(i);fn()}
  render()
  assert.ok(Math.abs(scale-1.2*Math.exp(.4))<.001)
  assert.equal(raster,scale,'final high-resolution rendering uses the entire gesture')
  assert.equal(pages.style.transform,'','no preview transform remains after commit')
  // Ordinary scrolling must not start a gesture or consume the event.
  render().onWheel({ctrlKey:false,preventDefault(){assert.fail('ordinary scroll was blocked')}})
  assert.equal(frames.size,0);assert.equal(timers.size,0)
  const next = render()
  next.onWheel({ctrlKey:true,deltaY:10,clientX:350,clientY:350,preventDefault(){}})
  next.finishPdfPinch() // pointerdown commits before a mode button/selection click.
  render();assert.equal(frames.size,0);assert.equal(timers.size,0);assert.equal(pages.style.transform,'')
  render().onWheel({ctrlKey:true,deltaY:-10,clientX:350,clientY:350,preventDefault(){}})
  cleanup();assert.equal(frames.size,0);assert.equal(timers.size,0,'unmount cancels a live gesture')
})

test('PDF zoom updates layout immediately but coalesces raster work until the gesture settles', () => {
  const start = source.indexOf('      const [scale, setScale] =')
  const end = source.indexOf('      const [error, setError]', start)
  const create = new Function('React', 'window', 'PDF_FIRST_SCALE', 'PDF_ZOOM_DRAW_DELAY',
    `${source.slice(start, end)}; return {scale, setScale, raster: typeof pdfRasterScale === 'undefined' ? scale : pdfRasterScale}`)
  const mount = () => {
    const states = [], effects = [], timers = new Map()
    let cursor = 0, effectCursor = 0, clock = 0, nextId = 0, dirty = true, value
    const render = () => {
      cursor = effectCursor = 0; dirty = false
      value = create({
        useState(initial) {
          const i = cursor++; if (!(i in states)) states[i] = initial
          return [states[i], next => { states[i] = next; dirty = true }]
        },
        useEffect(fn, deps) {
          const i = effectCursor++, previous = effects[i]
          if (previous && deps.every((v,j) => Object.is(v,previous.deps[j]))) return
          previous?.cleanup?.(); effects[i] = { deps, cleanup: fn() }
        },
      }, {setTimeout(fn,delay){const id=++nextId;timers.set(id,{fn,at:clock+delay});return id},
        clearTimeout(id){timers.delete(id)}}, 1.2, 400)
      return value
    }
    return { render, zoom(scale){value.setScale(scale);return render()},
      tick(ms){clock+=ms;for(const [id,timer] of timers) if(timer.at<=clock){timers.delete(id);timer.fn()}return dirty?render():value},
      unmount(){effects.forEach(e=>e.cleanup?.())}, pending:()=>timers.size }
  }
  const a = mount(), b = mount()
  assert.equal(a.render().raster, 1.2, 'initial bitmap must not wait for a zoom timer')
  b.render()
  for(let n=1;n<=24;n++) {
    const state = a.zoom(1.2+n/100)
    assert.equal(state.scale,1.2+n/100,'layout follows every input')
    assert.equal(a.tick(16).raster,1.2,'no intermediate high-resolution redraw')
    assert.equal(a.pending(),1,'one replaceable timer per document')
  }
  assert.equal(a.tick(384).raster,1.44,'final bitmap must reach the requested scale')
  assert.equal(b.tick(1000).raster,1.2,'another material keeps its own resolution')
  a.zoom(2);a.unmount();assert.equal(a.pending(),0,'closing a material cancels pending work')
  // Test the actual parent/child wiring, not only the scheduling effect.
  assert.match(source,/doc: pdfDoc, number, scale: pdfRasterScale/)
  assert.match(source,/const rasterSettled = scale === pdfRasterScale && !pdfZooming/)
  assert.match(source,/enabled: rasterSettled &&/)
})

test('PDF zoom keeps the same page point fixed despite page gaps and centering', () => {
  const start = source.indexOf('      const pdfZoomAnchor =')
  assert.ok(start >= 0, 'all zoom controls need a page-relative anchor')
  const end = source.indexOf('      const onWheel =', start)
  const saved = { current: null }, navigated = { current: null }
  let scale = 1.2, layoutScale = scale, top = 9000, left = 30
  const wrap = { clientTop: 1, clientLeft: 1, clientWidth: 500, clientHeight: 600,
    get scrollTop(){return top}, set scrollTop(v){top = Math.max(0,v)},
    get scrollLeft(){return left}, set scrollLeft(v){left = Math.max(0,v)},
    getBoundingClientRect:()=>({left:100,top:50}) }
  const frame = { getBoundingClientRect:()=>({left:101 + Math.max(0,(500-600*layoutScale)/2)-left,
    top:51+9*850*layoutScale-top,width:600*layoutScale,height:840*layoutScale}) }
  const slot = { hidden:false, querySelector:()=>frame }
  const pageRefs = { current:new Map([[10,slot]]) }, effects = []
  let refIndex = 0
  const React = {useRef:()=>refIndex++ === 0 ? saved : {current:null}, useState:()=>[false,()=>{}],
    useLayoutEffect:fn=>effects.push(fn)}
  wrap.querySelector = () => null; wrap.parentElement = {querySelector:()=>null}
  const build = new Function('React','wrapRef','pageRefs','page','scale','setScale','navigatedScrollTop','PDF_MIN_SCALE','PDF_MAX_SCALE',
    `const props = {visible:true};${source.slice(start,end)}; return changePdfScale`)
  const render = () => { effects.length=0; refIndex=0; const change=build(React,{current:wrap},pageRefs,10,scale,v=>{scale=v},navigated,.4,4); effects.forEach(fn=>fn());return change }
  const point=()=>{const r=frame.getBoundingClientRect();return [(351-r.left)/r.width,(351-r.top)/r.height]}
  const before=point()
  for (const next of [1.4,1.6,1.3,1.2]) {
    render()(next,{clientX:351,clientY:351});layoutScale=scale;render()
    point().forEach((v,i)=>assert.ok(Math.abs(v-before[i])<1e-9))
    assert.equal(navigated.current,top)
  }
})

test('a PDF page keeps the previous picture until the new lossless image decodes', async () => {
  const helper = source.indexOf('    function releasePdfImage(')
  const start = helper >= 0 ? helper : source.indexOf('    function PdfPage(')
  const end = source.indexOf('    function pdfPageSelection(', start)
  const build = new Function('React', 'h', 'document', 'URL', 'pdfBitmapSize', 'pdfChromiumVersion',
    source.slice(start, end) + '\nreturn PdfPage')
  const encodes = [], images = [], rasters = [], revoked = []
  const activeUrls = new Map()
  let nextUrl = 0
  const urls = {
    createObjectURL(blob) {
      const url = 'blob:pdf-test-' + ++nextUrl
      activeUrls.set(url, blob)
      return url
    },
    revokeObjectURL(url) {
      assert.ok(activeUrls.delete(url), 'the URL must belong to a live page image and be revoked exactly once')
      revoked.push(url)
    },
  }
  const document = {
    createElement(tag) {
      if (tag === 'canvas') return { style: {}, getContext() { return { canvas: this, drawImage() {} } },
        toBlob(callback, format, quality) { encodes.push({ callback, format, quality, width: this.width, height: this.height }) } }
      assert.equal(tag, 'img')
      const image = { style: {}, dataset: {}, attributes: {}, src: '', setAttribute(key, value) { this.attributes[key] = value },
        remove() { if (host.firstElementChild === this) host.firstElementChild = null },
        decode() { return new Promise((resolve, reject) => {
          this.finish = () => { const blob = activeUrls.get(this.src)
            if (blob) { this.naturalWidth = blob.width; this.naturalHeight = blob.height }
            resolve()
          }
          this.fail = reject
        }) } }
      images.push(image)
      return image
    },
  }
  const refs = [], effects = [], states = []
  let refIndex, effectIndex, stateIndex
  const React = {
    useRef(value) { return refs[refIndex++] ??= { current: value } },
    useState(value) {
      const i = stateIndex++
      if (!(i in states)) states[i] = value
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }]
    },
    useEffect(run, deps) {
      const i = effectIndex++
      const previous = effects[i]
      if (previous && deps.every((value, j) => Object.is(value, previous.deps[j]))) return
      previous?.stop?.()
      effects[i] = { deps, run }
    },
  }
  const h = (tag, props, ...children) => ({ tag, props, children })
  const size = (w, h) => ({ width: Math.round(w), height: Math.round(h), factor: 1 })
  const PdfPage = build(React, h, document, urls, size, () => 152)
  const host = { firstElementChild: null, style: { width: '800px', height: '600px' },
    replaceChildren(child) { this.firstElementChild = child ?? null } }
  const props = { enabled: true, retain: true, dpr: 1, number: 2, pageSize: { width: 800, height: 600 },
    rasterQueue: { enqueue(number, paint) { void paint(); return () => {} }, remember() {} },
    doc: { getPage: async () => ({
      getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
      render({ canvasContext }) {
        const task = { canvas: canvasContext.canvas, cancel() { this.cancelled = true } }
        task.promise = new Promise(resolve => { task.finish = resolve })
        rasters.push(task)
        return task
      },
    }) },
  }
  function update(scale) {
    refIndex = effectIndex = stateIndex = 0
    const frame = PdfPage({ ...props, scale })
    const surface = frame.children[0]
    surface.props.ref.current = surface.tag === 'canvas' ? document.createElement('canvas') : host
    for (const entry of effects) {
      if (!entry.run) continue
      entry.stop = entry.run()
      entry.run = null
    }
  }
  const settle = () => new Promise(resolve => setImmediate(resolve))
  async function raster(scale) {
    update(scale)
    await settle()
    rasters.at(-1).finish()
    await settle()
  }
  async function encoded(entry) { entry.callback({ width: entry.width, height: entry.height }); await settle() }

  await raster(1)
  assert.equal(encodes.length, 1, 'the actual rendered pixels must be encoded into a static image')
  assert.deepEqual([encodes[0].format, encodes[0].quality], ['image/webp', 1])
  assert.equal(host.firstElementChild, null)
  await encoded(encodes[0])
  assert.equal(host.firstElementChild, null, 'an image is not displayed while its decode is pending')
  assert.deepEqual([host.style.width, host.style.height], ['800px', '600px'])
  const first = images.at(-1)
  first.finish()
  await settle()
  assert.equal(host.firstElementChild, first)
  assert.equal(first.attributes['data-pdf-bitmap'], '2')
  assert.deepEqual([first.naturalWidth, first.naturalHeight], [600, 800])
  assert.deepEqual([host.style.width, host.style.height], ['600px', '800px'])
  const firstUrl = first.src

  await raster(1.2)
  const obsoleteEncode = encodes.at(-1)
  await raster(1.3)
  await encoded(encodes.at(-1))
  const obsoleteDecode = images.at(-1)
  const obsoleteUrl = obsoleteDecode.src
  await raster(1.5)
  await encoded(encodes.at(-1))
  const latest = images.at(-1)
  const latestUrl = latest.src
  assert.equal(host.firstElementChild, first)
  assert.ok(activeUrls.has(firstUrl), 'the displayed image must stay usable through the next decode')
  latest.finish()
  await settle()
  assert.equal(host.firstElementChild, latest)
  assert.deepEqual([latest.naturalWidth, latest.naturalHeight], [900, 1200])
  await encoded(obsoleteEncode)
  obsoleteDecode.finish()
  await settle()
  assert.equal(host.firstElementChild, latest, 'neither an old blob nor a late decode may replace this image')
  assert.equal(activeUrls.has(obsoleteUrl), false)
  assert.equal(activeUrls.has(firstUrl), false, 'a replaced URL is released')
  assert.ok(activeUrls.has(latestUrl))

  await raster(1.7)
  await encoded(encodes.at(-1))
  const failed = images.at(-1)
  const failedUrl = failed.src
  failed.fail(new Error('decode interrupted'))
  await settle()
  assert.equal(activeUrls.has(failedUrl), false)
  assert.equal(host.firstElementChild, latest, 'failed decoding keeps the readable bitmap')
  await raster(1.9)
  const emptyEncode = encodes.at(-1)
  emptyEncode.callback(null)
  await settle()
  assert.equal(host.firstElementChild, latest, 'failed encoding preserves the previous image')
  await raster(2)
  const unmountedEncode = encodes.at(-1)
  for (const entry of effects) entry.stop?.()
  await encoded(unmountedEncode)
  assert.equal(host.firstElementChild, null, 'unmount prevents pending work from reattaching the image')
  assert.equal(activeUrls.size, 0, 'unmount releases every outstanding URL')
  assert.equal(revoked.length, nextUrl)
})


test('PDF page publishing uses lossless WebP on verified Chromium and PNG elsewhere', async () => {
  const version = source.indexOf('    function pdfChromiumVersion(')
  const helpers = source.slice(version, source.indexOf('    let pdfModuleFlight', version)) +
    source.slice(source.indexOf('    function releasePdfImage('), source.indexOf('    function PdfPage('))
  const prepare = new Function('globalThis', 'document', 'URL', helpers + '\nreturn pdfPageImage')
  for (const [userAgent, format, quality] of [
    ['Chrome/152.0.0.0 Electron/44.7.0', 'image/webp', 1],
    ['Chrome/153.0.0.0', 'image/webp', 1],
    ['Chrome/151.0.0.0', 'image/png', undefined],
    ['Version/18 Safari/605.1.15', 'image/png', undefined],
  ]) {
    const encode = prepare({ navigator: { userAgent } },
      { createElement: () => ({ async decode() {} }) }, { createObjectURL: () => 'blob:page' })
    const calls = []
    await encode({ toBlob(done, type, value) { calls.push([type, value]); done(new Blob()) } }, () => true)
    assert.deepEqual(calls, [[format, quality]], userAgent)
  }
})
