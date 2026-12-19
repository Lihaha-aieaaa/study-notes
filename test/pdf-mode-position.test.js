import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('PDF page input keeps a draft until Enter or blur and can cancel with Escape', () => {
  const pdf = source.slice(source.indexOf('    function PdfViewer('))
  const commit = pdf.slice(pdf.indexOf('      const commitPdfPage'), pdf.indexOf('      const pdfZoomAnchor'))
  const inputEnd = pdf.indexOf("h('span', { className: 'sn-muted' }, `/ ")
  const input = pdf.slice(pdf.lastIndexOf("h('input',", inputEnd), inputEnd).trim().replace(/,$/, '')
  const create = new Function('h', 'page', 'pages', 'pageDraft', 'setPageDraft', 'goToPage', 't',
    `${commit}; return ${input}`)
  let draft = null
  const visited = []
  const render = () => create((_tag, props) => props, 9, 24, draft, value => { draft = value },
    next => visited.push(next), key => key)
  assert.equal(render()['aria-label'], 'readerPage')
  for (const value of ['', '1', '17']) {
    render().onChange({ currentTarget: { value } })
    assert.equal(render().value, value)
    assert.deepEqual(visited, [])
  }
  render().onKeyDown({ key: 'Enter', nativeEvent: { isComposing: true } })
  assert.deepEqual(visited, [], '输入法确认不能误触跳页')
  render().onKeyDown({ key: 'Enter', preventDefault() {} })
  assert.deepEqual(visited, [17])
  assert.equal(draft, null)

  for (const value of ['', '0', '2.5']) {
    render().onChange({ currentTarget: { value } })
    render().onBlur()
    assert.equal(render().value, 9)
  }
  assert.deepEqual(visited, [17])
  render().onChange({ currentTarget: { value: '20' } })
  render().onKeyDown({ key: 'Escape', preventDefault() {} })
  assert.equal(render().value, 9)
  render().onChange({ currentTarget: { value: '14' } })
  render().onBlur()
  assert.deepEqual(visited, [17, 14])
})

test('PDF mode switches retain the current page and within-page position in both directions', () => {
  const start = source.indexOf('      const pdfModePosition =')
  assert.ok(start >= 0, 'mode switches must capture and restore the displayed page position')
  const end = source.indexOf('      const onExcerptLocated', start)
  const create = new Function('React', 'wrapRef', 'pageRefs', 'page', 'mode', 'setMode', 'scrollToPdfTarget', 'navigatedScrollTop',
    `${source.slice(start, end)}; return togglePdfMode`)
  const saved = { current: null }, navigated = { current: null }
  let mode = 'scroll', currentPage = 10
  const wrap = { scrollTop: 9180, scrollLeft: 50, clientTop: 1, getBoundingClientRect: () => ({ top: 20 }) }
  const element = { getBoundingClientRect: () => ({ top: 21 + (mode === 'scroll' ? (currentPage - 1) * 1000 : 0) - wrap.scrollTop }) }
  const refs = new Map([[10, element], [4, element]])
  const React = { useRef: () => saved, useLayoutEffect: effect => effect() }
  const align = node => { wrap.scrollTop += node.getBoundingClientRect().top - 21 }
  const render = () => create(React, { current: wrap }, { current: refs }, currentPage, mode,
    update => { mode = update(mode) }, align, navigated)
  for (const page of [10, 4]) {
    currentPage = page
    for (const offset of [0, 180, 410]) {
      wrap.scrollTop = (page - 1) * 1000 + offset
      render()() // scroll → paged: the browser clamps the old book offset.
      wrap.scrollTop = 0; wrap.scrollLeft = 0
      render()
      assert.equal(mode, 'paged'); assert.equal(wrap.scrollTop, offset); assert.equal(wrap.scrollLeft, 50)
      assert.equal(navigated.current, offset, 'programmatic restoration must not be mistaken for manual scrolling')
      render()() // paged → scroll: restore a book-relative offset, not the first page.
      render()
      assert.equal(mode, 'scroll'); assert.equal(wrap.scrollTop, (page - 1) * 1000 + offset)
      assert.equal(navigated.current, wrap.scrollTop); assert.equal(saved.current, null)
    }
  }
})
