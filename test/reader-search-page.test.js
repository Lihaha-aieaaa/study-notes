import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'

function loader(fetch, page) {
  const html = fs.readFileSync(new URL('../web/reader.html', import.meta.url), 'utf8')
  const start = html.indexOf('        async function loadReadingPayload()')
  assert.ok(start >= 0, 'reader has a target-page loading path')
  const end = html.indexOf('        async function loadBook()', start)
  return new Function('fetch', 'MATERIAL', 'START_PAGE', `${html.slice(start, end)}; return loadReadingPayload`)(fetch, 'book A', page)
}

test('a truncated book fetches the requested page, preserving other loaded pages and material identity', async () => {
  const requests = []
  const load = loader(async url => {
    requests.push(url)
    return { json: async () => url.includes('?page=')
      ? { ok: true, pages: [{ index: 80, text: 'tailneedle' }], truncated: false }
      : { ok: true, material: { id: 'book A' }, pages: [{ index: 1, text: 'front' }, { index: 80, text: '…' }], truncated: true } }
  }, 80)
  const result = await load()
  assert.deepEqual(requests, ['/study-notes/material/book%20A', '/study-notes/material/book%20A?page=80'])
  assert.equal(result.material.id, 'book A')
  assert.deepEqual(result.pages, [{ index: 1, text: 'front' }, { index: 80, text: 'tailneedle' }])
})

test('normal books need no extra request; target-page failures are not disguised as successful jumps', async () => {
  let calls = 0
  await loader(async () => { calls++; return { json: async () => ({ ok: true, pages: [], truncated: false }) } }, 3)()
  assert.equal(calls, 1)
  await assert.rejects(loader(async url => ({ json: async () => url.includes('?page=') ? { ok: false, error: 'missing target' } : { ok: true, pages: [], truncated: true } }), 80)(), /missing target/)
})

test('startup initializes saved mode, but pending restoration cannot override a later search', async () => {
  const html = fs.readFileSync(new URL('../web/reader.html', import.meta.url), 'utf8')
  const start = html.indexOf('        async function loadBook()')
  const end = html.indexOf('        function renderBook(', start)
  const modeStart = html.indexOf('        function applyMode(')
  const modeEnd = html.indexOf('        /**', modeStart)
  for (const mode of ['scroll', 'paged']) {
    const timers=[], moves=[]; const scroller={scrollTop:123}; const docEl={dataset:{}}
    const create = new Function('window','scroller','moves','docEl', `
      const MATERIAL='A', START_PAGE=0, MODE_KEY='mode', docBody={}, jumpTotal={};
      let book, readMode='scroll', searchOwnsPosition=false, shownPage=1;
      const modeToggle={setAttribute(){}}, currentPage=()=>1, jumpToPage=()=>{};
      const loadReadingPayload=async()=>({ok:true,material:{id:'A'},pages:[],pageCount:3});
      const renderBook=()=>{}, rememberedPosition=()=>({page:1,scrollTop:900}), jumpWhenSettled=()=>{};
      const showOnly=()=>moves.push('page'), updateProgress=()=>moves.push('scroll'), post=()=>{};
      ${html.slice(modeStart,modeEnd)}
      ${html.slice(start,end)}
      return {loadBook, search(){searchOwnsPosition=true; scroller.scrollTop=123}};
    `)
    const reader=create({localStorage:{getItem:()=>mode,setItem(){}},setTimeout:fn=>timers.push(fn)},scroller,moves,docEl)
    await reader.loadBook()
    if (mode === 'paged') assert.equal(docEl.dataset.mode,'paged', 'mode must be initialized before search can arrive')
    moves.length=0; reader.search(); timers.forEach(fn=>fn())
    assert.equal(scroller.scrollTop,123)
    assert.deepEqual(moves,[])
  }
})
