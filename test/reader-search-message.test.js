import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

test('only this frame parent, session and material may navigate search', () => {
  const html = fs.readFileSync(new URL('../web/reader.html', import.meta.url), 'utf8')
  const start = html.indexOf("window.addEventListener('message', (event) => {")
  const end = html.indexOf('\n        /*', start)
  let listener; const navigated = []; const parent = {}
  const window = { parent, location: { origin: 'isolated' }, addEventListener: (_, fn) => { listener = fn } }
  new Function('window','MATERIAL','SESSION','navigateSearchHit',html.slice(start,end))(window,'A','s1',data=>navigated.push(data))
  const data = { source:'study-notes-host',type:'search',materialId:'A',sessionId:'s1',hit:{page:1,occurrence:1,query:'Bloch'} }
  listener({origin:'isolated',source:parent,data})
  listener({origin:'other',source:parent,data})
  listener({origin:'isolated',source:{},data})
  listener({origin:'isolated',source:parent,data:{...data,materialId:'B'}})
  listener({origin:'isolated',source:parent,data:{...data,sessionId:'s2'}})
  assert.deepEqual(navigated,[data])
})
