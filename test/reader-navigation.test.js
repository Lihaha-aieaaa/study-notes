import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const html = readFileSync(new URL('../web/reader.html', import.meta.url), 'utf8')
const fn = name => {
  const start = html.indexOf('        function ' + name + '(')
  assert.ok(start >= 0, name)
  return html.slice(start, html.indexOf('\n        }', start) + 10)
}

test('paged reading uses the visible section even if all hidden pages report top zero', () => {
  const sections = Array.from({ length: 8 }, (_, index) => ({
    dataset: { page: String(index + 1) }, getBoundingClientRect: () => ({ top: 0 }),
  }))
  const read = new Function('sections', `
    const docBody = {
      querySelectorAll: () => sections,
      getElementsByClassName: () => sections,
      querySelector: selector => sections.find(s => selector.includes('data-current')
        ? s.dataset.current === 'true' : selector.includes('"' + s.dataset.page + '"')) ?? null,
    }
    const readMode = 'paged', book = {pageCount: sections.length}, jumpInput = {}, document = {},
      scroller = { scrollTop: 0, scrollHeight: 300, clientHeight: 500, scrollTo({top}) { this.scrollTop = top } },
      progressEl = { style: {} }, metaEl = {}, sectionTop = () => 0, window = {setTimeout(){}}
    let shownPage = 1, rememberTimer = null, saved
    const rememberPosition = () => { saved = shownPage }
    ${fn('currentPage')}
    ${fn('updateProgress')}
    ${fn('showOnly')}
    ${fn('turnPage')}
    showOnly(3)
    const first = [shownPage, currentPage(), saved, jumpInput.value]
    turnPage(1)
    return [first, [shownPage, currentPage(), saved, jumpInput.value]]
  `)
  assert.deepEqual(read(sections), [[3, 3, 3, '3'], [4, 4, 4, '4']])
})

test('a deep scroll locates its page without measuring every previous page', () => {
  const pages = 1000
  let measured = 0
  const sections = Array.from({length: pages}, (_, index) => ({
    dataset: { page: String(index + 1) },
    getBoundingClientRect() { measured++; return { top: index * 150 - 149700 } },
  }))
  const current = new Function('sections', `
    const docBody = { querySelectorAll: () => sections, getElementsByClassName: () => sections }
    const scroller = { scrollTop: 149700, getBoundingClientRect: () => ({top: 0}) }
    const readMode = 'scroll'
    ${fn('sectionTop')}
    ${fn('currentPage')}
    return currentPage()
  `)
  assert.equal(current(sections), 999)
  assert.ok(measured <= Math.ceil(Math.log2(pages)) + 1, `measured ${measured} pages`)
})

test('manual navigation cancels startup alignment even while images are loading', () => {
  const setup = new Function(`
    const readMode = 'scroll', scroller = {}
    let stopPageJump = () => {}, positions = [], resize = null, onLoad = null, tick = null
    const jumpToPage = page => { positions.push(page); return true }
    const docBody = {
      querySelectorAll: () => [{complete:false}],
      addEventListener(type, fn) { if (type === 'load') onLoad = fn },
      removeEventListener(type, fn) { if (type === 'load' && fn === onLoad) onLoad = null },
    }
    class ResizeObserver {
      constructor(fn) { resize = fn }
      observe() {}
      disconnect() { resize = null }
    }
    const window = {setInterval(fn) { tick = fn }, clearInterval() { tick = null }}
    ${fn('jumpWhenSettled')}
    jumpWhenSettled(7)
    stopPageJump()
    jumpToPage(2)
    onLoad?.(); resize?.(); tick?.()
    return positions
  `)
  assert.deepEqual(setup(), [7, 2])
})

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
test('only the current slide or the reading iframe fetches content when the list provides a format', async () => {
  const start = client.indexOf('    let readerMetadataFlight')
  const end = client.indexOf('    function ReaderTab(', start)
  const materials = ['pdf', 'pptx', 'epub', 'markdown'].map(format => ({ id: format, format }))
  const calls = []
  const load = new Function('getJson', client.slice(start, end) + '; return loadReaderMaterial')(async url => {
    calls.push(url)
    return {materials}
  })
  assert.deepEqual(await Promise.all(materials.map(row => load(row.id))), materials.map(material => ({material})))
  assert.deepEqual(calls, ['/study-notes/material'])
  await load('unknown')
  assert.deepEqual(calls.slice(1), ['/study-notes/material', '/study-notes/material/unknown'])
})

test('slides keep text and indent proportional and use the extracted figure at the same position', () => {
  const start = client.indexOf('    const PPTX_BASE_WIDTH')
  const end = client.indexOf('    function PptxPage(', start)
  const {pptxShapes, PptxShape} = new Function('h', client.slice(start, end) + ';return {pptxShapes, PptxShape}')(
    (tag, props, children) => ({tag, props, children}))
  const shape = {kind:'picture',image:'ppt/media/image2.png'}
  const text = {kind:'text',paragraphs:[{level:1,runs:[{text:'第二层',sizePt:18}]}]}
  const shapes = [{...shape, image:null}, text, shape]
  const image = {ok:true,url:'/study-notes/assets/slides/fig-024.png',caption:'课件第 3 页'}
  const render = images => pptxShapes({shapes,images}).map(shape => PptxShape({shape}))
  const [missing, body, picture] = render([{ok:false},image])
  assert.equal(missing.tag, 'div')
  assert.equal(picture.tag, 'img')
  assert.equal(picture.props.src, image.url)
  assert.equal(picture.props.alt, image.caption)
  const style = body.children[0].props.style
  assert.equal(style.fontSize, '2.5cqi')
  assert.equal(style.paddingLeft, (28 * 100 / 960) + 'cqi')
  assert.equal(render([image])[2].tag, 'div', 'extra shapes must not display another picture by mistake')
  assert.equal(render([image,{ok:false}])[2].tag, 'div', 'never request an unavailable asset')
})

test('a deck with inherited zero-height placeholders flows in document order instead of stacking text', async () => {
  const { extractPptx } = await import('../src/ingest/pptx.js')
  const fixture = readFileSync(new URL('fixtures/python-pptx-deck.pptx', import.meta.url))
  const { pages } = extractPptx(fixture)
  const start = client.indexOf('    const PPTX_BASE_WIDTH')
  const end = client.indexOf('    function PptxPage(', start)
  const { needsSlideFlow, PptxShape } = new Function('h', client.slice(start, end) + ';return {needsSlideFlow, PptxShape}')(
    (tag, props, children) => ({tag, props, children}))
  for (const page of pages) {
    const flow = needsSlideFlow(page.shapes)
    assert.equal(flow, true)
    for (const shape of page.shapes.filter(s => s.kind === 'text')) {
      const block = PptxShape({shape,flow})
      assert.equal(block.props.style.position, undefined)
      assert.equal(block.children[0].props.style.fontSize, undefined)
    }
  }
  const positioned = [{kind:'text',paragraphs:[{}],box:{x:0.1,y:0.2,w:0.7,h:0.25}}]
  assert.equal(needsSlideFlow(positioned), false)
  assert.equal(PptxShape({shape:positioned[0]}).props.style.left, '10%')
})

test('a missing first image keeps the next figure at its own marker, including truncated pages', () => {
  const render = new Function(`
    const document = {createElement:tag => ({
      tag, dataset:{}, children:[], appendChild(node) { this.children.push(node) },
    })}
    const groupLines = text => text ? [{text}] : []
    const appendRichText = (node, text) => { node.textContent = text }
    const renderFigure = (image, page, book, block) => ({dataset:{block}, textContent:image.url})
    ${fn('missingFigure')}
    ${fn('renderPage')}
    return renderPage
  `)()
  const page = {index:1, images:[{ok:false,url:null},{ok:true,url:'/study-notes/assets/m/fig-002.png'}]}
  function blocks(text, image) {
    return render({...page, text, placeholders:{image}}, {}).children.slice(1)
  }
  const epub = blocks('周期势[图]能隙[图]结论', 2)
  assert.equal(epub[1].className, 'block missing')
  assert.equal(epub[3].textContent, page.images[1].url)
  assert.deepEqual(epub.map(b => Number(b.dataset.block)), [1,2,3,4,5])
  const markdown = blocks('周期势[图: 缺失]能隙[图]结论', 1)
  assert.equal(markdown[0].textContent, '周期势[图: 缺失]能隙')
  assert.equal(markdown[1].textContent, page.images[1].url)
  const truncated = blocks('周期势[图]能隙…', 2)
  assert.equal(truncated[1].className, 'block missing')
  assert.equal(truncated.length, 3, 'do not append images whose markers were truncated')
})
