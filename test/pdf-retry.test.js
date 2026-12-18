import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('PDF load failure can retry the same file and recover without another reader', async () => {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const decoderStart = source.indexOf('    function pdfImageDecoderOverride(')
  const decoder = source.slice(decoderStart, source.indexOf('    let pdfModuleFlight', decoderStart))
  const start = source.indexOf('      React.useEffect(', source.indexOf('// 1) 引擎 + 文档'))
  const end = source.indexOf('      // 换屏', start)
  let retry = 0, error = '', busy = false, doc = null, pages = 0, attempts = 0, previous, clean
  const urls = [], destroyed = [], sampled = []
  const retryPage = { current: null }, pageNavigation = { current: 1 }
  const React = { useEffect(effect, deps) {
    if (previous && deps.every((value, i) => value === previous[i])) return
    clean?.(); previous = deps; clean = effect()
  } }
  const load = new Function('React', 'url', 'pdfRetry', 'setError', 'setBusy', 'loadPdfjs', 'PDFJS_CMAPS', 'PDFJS_STANDARD_FONTS', 'setPdfDoc', 'setPages', 'firstPage', 'setPageSize', 'retryPage', `${decoder}\n${source.slice(start, end)}`)
  const render = () => load(React, '/isolated.pdf', retry, v => { error = v }, v => { busy = v }, async () => ({ getDocument({ url }) {
    urls.push(url)
    const attempt = ++attempts
    return {
      promise: attempt === 1 ? Promise.reject(Error('offline')) : Promise.resolve({
        numPages: 2, getPage: async number => {
          sampled.push(number)
          return { getViewport: () => ({ width: 600, height: 800 }) }
        },
      }),
      destroy: async () => { destroyed.push(attempt) },
    }
  } }), '', '', v => { doc = v }, v => { pages = v }, { current: 1 }, () => {}, retryPage)
  const settle = () => new Promise(resolve => setImmediate(resolve))
  render(); await settle()
  assert.equal(error, 'offline'); assert.equal(busy, false); assert.equal(doc, null)
  render(); await settle(); assert.equal(attempts, 1)
  const button = source.slice(source.indexOf("'data-pdf-retry'"), source.indexOf('const numbers = []', start))
  const callback = button.match(/onClick: (\(\) => \{[\s\S]+?\n\s+\}),\n\s+style:/)[1]
  new Function('setPdfRetry', 'retryPage', 'pageNavigation', 'page', `return (${callback})`)(
    update => { retry = update(retry) }, retryPage, pageNavigation, 2,
  )()
  assert.equal(retryPage.current, 2)
  assert.equal(pageNavigation.current, null, 'retry navigates again once the PDF returns')
  render(); await settle()
  assert.equal(error, ''); assert.equal(busy, false); assert.equal(pages, 2); assert.ok(doc)
  assert.deepEqual(urls, ['/isolated.pdf', '/isolated.pdf']); clean()
  assert.deepEqual(sampled, [2], 'retry samples the page where the failure happened')
  assert.deepEqual(destroyed, [1, 2], 'retry and unmount release the previous PDF.js loading task')
})
