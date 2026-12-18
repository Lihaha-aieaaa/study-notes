import assert from 'node:assert/strict'
import test from 'node:test'
import { readerAddress, readerMaterial, readPosition, savePosition, createReaderConsumer, openReaderResource } from '../web/reader-tabs.js'
const storage=()=>{const values=new Map();return {getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)}}
test('resource identities round-trip materials without including page numbers',()=>{
 for(const id of ['week02','书 / A?#'])assert.equal(readerMaterial(readerAddress(id)),id)
 assert.notEqual(readerAddress('week02'),readerAddress('week03'))
 for(const a of ['sidebar://study-notes:reader','dsh-resource://file/a','dsh-resource://study-notes/material/%FF'])assert.equal(readerMaterial(a),null)
})
test('native open reuses a material address and rejects another active session',()=>{
 const calls=[],sidebar={mounted:{getSnapshot:()=> 's1'},openResource:(...a)=>calls.push(a)}
 for(const [materialId,page] of [['A',3],['B',8],['A',10]])openReaderResource(sidebar,'s1',{materialId,page,title:'Book'})
 assert.equal(new Set(calls.map(x=>x[0])).size,2);assert.equal(calls[2][1].params.page,10);assert.equal(calls[0][1].params.title,'Book')
 assert.throws(()=>openReaderResource(sidebar,'s2',{materialId:'A'}),/session/i);assert.equal(calls.length,3)
})
test('positions are isolated by both session and material, including storage failures',()=>{
 const s=storage();savePosition(s,'s1','A',{page:3});savePosition(s,'s1','B',{page:8});savePosition(s,'s2','A',{page:10})
 assert.equal(readPosition(s,'s1','A').page,3);assert.equal(readPosition(s,'s1','B').page,8);assert.equal(readPosition(s,'s2','A').page,10);assert.equal(readPosition(s,'s2','B'),null)
 assert.equal(readPosition({getItem(){throw Error('private')}},'s1','A'),null)
 assert.doesNotThrow(()=>savePosition({setItem(){throw Error('private')}},'s1','A',{page:2}))
})
test('FIFO consumer confirms only after opening and retries ACK without navigating twice',async()=>{
 let pending=[{seq:1,at:1,materialId:'A'},{seq:2,at:2,materialId:'B'}],fail=true;const events=[]
 const poll=createReaderConsumer({read:async()=>pending,open:async r=>events.push('open'+r.seq),active:()=>true,acknowledge:async r=>{events.push('ack'+r.seq);if(fail){fail=false;throw Error('offline')}pending=pending.filter(x=>x.seq!==r.seq)}})
 await assert.rejects(poll(),/offline/);await poll();assert.deepEqual(events,['open1','ack1','ack1','open2','ack2']);assert.deepEqual(pending,[])
})
test('consumer retries open failures, serializes polls, and stops for departed sessions',async()=>{
 let calls=0,acks=0,active=true;const poll=createReaderConsumer({read:async()=>[{seq:1,at:1}],active:()=>active,open:async()=>{if(++calls===1)throw Error('unavailable')},acknowledge:async()=>acks++})
 await assert.rejects(poll(),/unavailable/);assert.equal(acks,0);await Promise.all([poll(),poll()]);assert.equal(calls,2);assert.equal(acks,1)
 active=false;await poll();assert.equal(calls,2)
})
test('a new request after host restart is not mistaken for an old sequence',async()=>{
 let request={seq:1,at:1},calls=0;const poll=createReaderConsumer({read:async()=>[request],active:()=>true,open:async()=>calls++,acknowledge:async()=>{}})
 await poll();request={seq:1,at:2};await poll();assert.equal(calls,2)
})

test('the material picker sends its selected material and title through the existing iframe protocol', async () => {
  const {readFileSync}=await import('node:fs')
  const html=readFileSync(new URL('../web/reader.html',import.meta.url),'utf8')
  const start=html.indexOf('function post(type, text, extra)')
  const end=html.indexOf('\n        }',start)+10
  const calls=[]
  const win={parent:{postMessage:(value)=>calls.push(value)},location:{origin:'http://isolated'}}
  const post=new Function('window','titleEl','book','MATERIAL','shownPage',`return (${html.slice(start,end)})`)(win,{textContent:'picker'},null,'',0)
  post('open-material','',{materialId:'book-A',title:'Book A'})
  assert.equal(calls[0].materialId,'book-A');assert.equal(calls[0].title,'Book A')
})


test('reflow reopening preserves full saved position while explicit navigation carries its page', async () => {
  const { readFileSync } = await import('node:fs')
  const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const start = client.indexOf('const params = new URLSearchParams()', client.indexOf('function ReaderTab(props)'))
  const end = client.indexOf('const serialized = params.toString()', start)
  const makeParams = new Function('target', 'sessionId', `${client.slice(start, end)}; return params`)
  // target now distinguishes restored page from explicit tool/search navigation.
  const savedTarget = { materialId: 'book-A', page: 9, requestedPage: null }
  assert.equal(makeParams(savedTarget, 's1').has('page'), false)
  assert.equal(makeParams({ ...savedTarget, requestedPage: 3 }, 's1').get('page'), '3')
  assert.equal(makeParams(savedTarget, 's1').get('material'), 'book-A')
})

test('reflow scroll restoration does not start a competing page-alignment loop', async () => {
  const { readFileSync } = await import('node:fs')
  const html = readFileSync(new URL('../web/reader.html', import.meta.url), 'utf8')
  // Execute the actual navigation statement, including its condition after the fix.
  const lineStart = html.lastIndexOf('\n', html.indexOf('jumpWhenSettled(startPage)')) + 1
  const lineEnd = html.indexOf('\n', lineStart)
  const navigate = new Function('saved', 'START_PAGE', 'readMode', 'startPage', 'jumpWhenSettled', 'searchOwnsPosition', html.slice(lineStart, lineEnd))
  const calls = []
  navigate({ scrollTop: 114, page: 1 }, 0, 'scroll', 1, page => calls.push(page))
  assert.deepEqual(calls, [])
  navigate({ scrollTop: 114, page: 1 }, 3, 'scroll', 3, page => calls.push(page))
  navigate({ scrollTop: 114, page: 1 }, 0, 'paged', 1, page => calls.push(page))
  assert.deepEqual(calls, [3, 1])
  navigate(null, 3, 'paged', 3, page => calls.push(page), true)
  assert.deepEqual(calls, [3, 1], 'an explicit search also owns startup navigation')
})
