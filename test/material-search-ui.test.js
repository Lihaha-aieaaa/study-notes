import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'

// Execute the real component with isolated hook slots; promises are controlled
// so stale responses can arrive in an order that clicking alone cannot guarantee.
function component(request) {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const start = source.indexOf('    function MaterialSearch(')
  assert.ok(start >= 0, 'the per-material search component exists')
  const end = source.indexOf('\n    function ReaderTab(', start)
  const slots = []; let cursor = 0; const cleanup = []
  const React = {
    useState(value) { const i = cursor++; if (!(i in slots)) slots[i] = value; return [slots[i], value => { slots[i] = value }] },
    useRef(value) { const i = cursor++; return slots[i] ??= { current: value } },
    useEffect(fn) { const i = cursor++; if (!(i in slots)) { slots[i] = true; cleanup.push(fn()) } },
  }
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter(Boolean) })
  const render = new Function('React', 'h', 'useStudyText', 'getJson', `${source.slice(start, end)}; return MaterialSearch`)(React, h, () => ({ t: (key, ...args) => [key, ...args].join(':') }), request)
  return { render(props) { cursor = 0; return render(props) }, unmount() { cleanup.forEach(fn => fn?.()) } }
}
function find(node, predicate) {
  if (!node || typeof node !== 'object') return undefined
  if (predicate(node)) return node
  return node.children.map(child => find(child, predicate)).find(Boolean)
}
function input(view) { return find(view, node => node.type === 'input') }
function submit(view) { return find(view, node => node.type === 'form').props.onSubmit({ preventDefault() {} }) }
function hit(view) { return find(view, node => node.props['data-search-current'] !== undefined) }

const result = (id, page) => ({ ok: true, materialId: id, textAvailable: true, hits: [{ page, occurrence: 0, before: 'left ', match: 'needle', after: ' right' }] })

test('two material search components retain their own query, result and navigation callback', async () => {
  const requests = [], opened = []
  const request = url => new Promise(resolve => requests.push({ url, resolve }))
  const a = component(request), b = component(request)
  const pa = { materialId: 'A', onNavigate: hit => { if (hit) opened.push(['A', hit.page]) } }
  const pb = { materialId: 'B', onNavigate: hit => { if (hit) opened.push(['B', hit.page]) } }
  input(a.render(pa)).props.onChange({ target: { value: 'needle A' } })
  input(b.render(pb)).props.onChange({ target: { value: 'needle B' } })
  const first = submit(a.render(pa)), second = submit(b.render(pb))
  assert.match(requests[0].url, /\/A\?search=needle%20A/)
  assert.match(requests[1].url, /\/B\?search=needle%20B/)
  requests[1].resolve(result('B', 8)); await second
  requests[0].resolve(result('A', 3)); await first
  assert.deepEqual(opened, [['B', 8], ['A', 3]])
  assert.ok(hit(a.render(pa))); assert.ok(hit(b.render(pb)))
  assert.equal(input(a.render(pa)).props.value, 'needle A')
  assert.equal(input(b.render(pb)).props.value, 'needle B')
})

test('editing, clearing, unmounting and another material response cannot install stale hits', async () => {
  const requests = []
  const search = component(url => new Promise(resolve => requests.push({ url, resolve })))
  const props = { materialId: 'A', onNavigate(hit) { if (hit) throw Error('must not navigate') } }
  input(search.render(props)).props.onChange({ target: { value: 'old' } })
  const first = submit(search.render(props))
  input(search.render(props)).props.onChange({ target: { value: 'new' } })
  const second = submit(search.render(props))
  requests[1].resolve(result('B', 8)); await second
  requests[0].resolve(result('A', 3)); await first
  assert.equal(hit(search.render(props)), undefined)
  const third = submit(search.render(props))
  input(search.render(props)).props.onChange({ target: { value: '' } })
  requests[2].resolve(result('A', 3)); await third
  assert.equal(hit(search.render(props)), undefined)
  input(search.render(props)).props.onChange({ target: { value: 'gone' } })
  const fourth = submit(search.render(props)); search.unmount()
  requests[3].resolve(result('A', 3)); await fourth
  assert.equal(hit(search.render(props)), undefined)
})


test('search navigation changes only its target and repeats even when the page is unchanged', () => {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const start = source.indexOf('      const navigateSearch = hit =>')
  const end = source.indexOf('      React.useEffect', start)
  let a = { materialId: 'A', page: 1, revision: 1, excerpt: { text: 'old' } }
  const b = { materialId: 'B', page: 8, revision: 1 }
  const navigate = new Function('setTarget', 'searchNavigation', `${source.slice(start, end)}; return navigateSearch`)(update => { a = update(a) }, { current: 0 })
  navigate({ page: 3, occurrence: 1, query: 'bloch' })
  const first = a.revision
  navigate({ page: 3, occurrence: 1, query: 'bloch' })
  assert.notEqual(a.revision, first)
  assert.equal(a.page, 3); assert.equal(a.search.occurrence, 1); assert.equal(a.search.query, 'bloch'); assert.equal(a.excerpt, null)
  assert.equal(a.materialId, 'A'); assert.equal(b.page, 8); assert.equal(b.revision, 1)
})

test('next/previous and Enter traverse all occurrences and wrap without another search request', async () => {
  let requests = 0; const opened = []
  const search = component(async () => { requests++; return { ...result('A', 3), hits: [
    { page: 3, occurrence: 0 }, { page: 3, occurrence: 1 }, { page: 8, occurrence: 0 },
  ] } })
  const props = { materialId: 'A', onNavigate: hit => { if (hit) opened.push([hit.page, hit.occurrence]) } }
  input(search.render(props)).props.onChange({ target: { value: 'bLoCh' } })
  await submit(search.render(props))
  await submit(search.render(props))
  find(search.render(props), node => node.props['data-search-next']).props.onClick()
  find(search.render(props), node => node.props['data-search-next']).props.onClick()
  input(search.render(props)).props.onKeyDown({ key: 'Enter', shiftKey: true, preventDefault() {} })
  assert.deepEqual(opened, [[3, 0], [3, 1], [8, 0], [3, 0], [8, 0]])
  assert.equal(requests, 1)
})

test('repeated submission while waiting runs one search and an edited query can start immediately', async () => {
  const pending = []
  const opened = []
  const search = component(url => new Promise(resolve => pending.push({ url, resolve })))
  const props = { materialId: 'A', onNavigate: item => { if (item) opened.push(item.page) } }
  input(search.render(props)).props.onChange({ target: { value: 'first' } })
  const first = submit(search.render(props))
  const repeated = submit(search.render(props))
  assert.equal(pending.length, 1)
  input(search.render(props)).props.onChange({ target: { value: 'second' } })
  const second = submit(search.render(props))
  assert.equal(pending.length, 2)
  pending[1].resolve(result('A', 7))
  pending[0].resolve(result('A', 1))
  await Promise.all([first, repeated, second])
  assert.deepEqual(opened, [7])
})
