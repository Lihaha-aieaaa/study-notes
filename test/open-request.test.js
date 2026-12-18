/**
 * t95: the 「open this book at this page」 doorbell.
 *
 * The tool records it, `/study-notes/open?session=` reads it, the sidebar polls
 * it. These tests pin the two halves that are pure JS (the store and the tool's
 * wiring); the browser half is covered by the E2E evidence run.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply } from '../index.js'
import { openDatabase } from '../src/db.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { OPEN_PATH, createOpenRequests, openRequests } from '../src/reader.js'
import { createSourceOpenTool } from '../src/tools/source-open.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const readerSource = fs.readFileSync(path.join(ROOT, 'src', 'reader.js'), 'utf8')
const toolSource = fs.readFileSync(path.join(ROOT, 'src', 'tools', 'source-open.js'), 'utf8')

const entry = (page) => ({ url: `/study-notes/reader?material=m1&page=${page}`, materialId: 'm1', page, title: '数学八年级下册' })

test('the doorbell path exists with explicit queue and acknowledgement handlers', () => {
  assert.equal(OPEN_PATH, '/study-notes/open')
  assert.match(readerSource, /createOpenRequests/)
  assert.match(readerSource, /path: OPEN_PATH/)
  assert.match(readerSource, /openRequests\.pending/); assert.match(readerSource, /openRequests\.acknowledge/)
})

test('an empty or unknown session is a normal empty answer, never a guess', () => {
  const store = createOpenRequests()
  assert.equal((store.pending('')[0] ?? null), null)
  assert.equal((store.pending('nobody')[0] ?? null), null)
  assert.equal((store.pending(undefined)[0] ?? null), null)
  assert.equal(store.record('', entry(1)), null, 'no session id → no request')
})

test('every accepted request remains ordered and seq only grows', () => {
  const store = createOpenRequests()
  const first = store.record('s1', entry(10))
  const second = store.record('s1', entry(42))
  assert.ok(first !== null && second !== null)
  assert.ok(second.seq > first.seq, 'seq increases')
  assert.deepEqual(store.pending('s1'), [first, second])
})

test('sessions never see each other requests', () => {
  const store = createOpenRequests()
  store.record('s1', entry(7))
  assert.equal((store.pending('s2')[0] ?? null), null)
  store.record('s2', entry(9))
  assert.equal((store.pending('s1')[0] ?? null).page, 7)
  assert.equal((store.pending('s2')[0] ?? null).page, 9)
})

test('a malformed entry is ignored instead of ringing the doorbell', () => {
  const store = createOpenRequests()
  assert.equal(store.record('s1', { url: '' }), null)
  assert.equal(store.record('s1', null), null)
  assert.equal((store.pending('s1')[0] ?? null), null)
})

test('the tool only rings the doorbell on a successful open', () => {
  // `opened()` is the single success path (materialId / path / query all reach
  // it); refusals return before it, so they must contain no record() call.
  assert.match(toolSource, /openRequests\.record\(sessionId/)
  const openedBody = toolSource.slice(toolSource.indexOf('function opened('), toolSource.indexOf('function opened(') + 1400)
  assert.match(openedBody, /openRequests\.record\(sessionId/)
  for (const refusal of ['not-a-file', 'no-match', 'unknown-material']) {
    const at = toolSource.indexOf(refusal)
    assert.ok(at !== -1, `${refusal} branch must exist`)
    const branch = toolSource.slice(at, at + 400)
    assert.doesNotMatch(branch, /openRequests\.record/, `${refusal} must not ring the doorbell`)
  }
  // No session id means "just tell me the address".
  assert.match(toolSource, /typeof args\?\.sessionId === 'string'/)
})

/* ── 真调工具：不是读源码，是把 execute() 跑一次 ───────────────────── */

/**
 * A throwaway data dir with one or two `.md` books in it.
 *
 * `.md` is a first-class ingest format here and needs no PDF fixture, so the
 * tool runs against a real registry row rather than a hand-made object.
 *
 * @param {Array<{ dir: string, name: string }>} books
 */
function withBooks(books, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-open-'))
  try {
    const db = openDatabase(':memory:')
    const rows = []
    for (const book of books) {
      const file = path.join(root, 'books', book.dir, book.name)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `# ${book.name}\n\n第 42 页的正文。\n`)
      rows.push(registerMaterial(db, file))
    }
    return body({ db, rows, root })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

/** Run one tool definition the way the registry does. */
function runTool(tool, args) {
  return tool.execute(args, { callId: `t-${tool.name}`, arguments: args, signal: new AbortController().signal })
}

test('the tool really rings the doorbell on a successful open', async () => {
  await withBooks([{ dir: '数学/八年级下册', name: '数学八年级下册.md' }], async ({ db, rows }) => {
    const tool = createSourceOpenTool({ db })
    const session = 't-open-success'
    const result = await runTool(tool, { query: '八年级下册', page: 42, sessionId: session })

    assert.equal(result.ok, true, 'a single match opens the book')
    assert.equal(result.materialId, rows[0].id)
    assert.match(result.url, /page=42/)
    assert.equal(result.openRequest, true, 'the tool reports that it rang')

    const recorded = (openRequests.pending(session)[0] ?? null)
    assert.ok(recorded !== null, 'the store holds the request')
    assert.equal(recorded.page, 42)
    assert.equal(recorded.materialId, rows[0].id)
    assert.ok(recorded.seq > 0)
    assert.equal(recorded.url, result.url)
  })
})

test('a query that matches nothing never rings the doorbell', async () => {
  await withBooks([{ dir: '数学/八年级下册', name: '数学八年级下册.md' }], async ({ db }) => {
    const tool = createSourceOpenTool({ db })
    const session = 't-open-nomatch'
    const result = await runTool(tool, { query: '不存在的书 xyz', page: 42, sessionId: session })

    assert.equal(result.ok, false)
    assert.equal((openRequests.pending(session)[0] ?? null), null, 'a refusal must not move the reader')
  })
})

test('two matches ask which book instead of guessing, and ring nothing', async () => {
  const books = [
    { dir: '数学/八年级下册', name: '数学八年级下册.md' },
    { dir: '数学/八年级上册', name: '数学八年级上册.md' },
  ]
  await withBooks(books, async ({ db }) => {
    const tool = createSourceOpenTool({ db })
    const session = 't-open-ambiguous'
    const result = await runTool(tool, { query: '数学', page: 42, sessionId: session })

    assert.equal(result.ok, false, 'ambiguous is a question, not an open')
    assert.ok(Array.isArray(result.candidates) && result.candidates.length >= 2)
    assert.equal((openRequests.pending(session)[0] ?? null), null)
  })
})

test('without a session the tool returns the address and rings nothing', async () => {
  await withBooks([{ dir: '数学/八年级下册', name: '数学八年级下册.md' }], async ({ db }) => {
    const tool = createSourceOpenTool({ db })
    const session = 't-open-nosession'
    const result = await runTool(tool, { query: '八年级下册', page: 42 })

    assert.equal(result.ok, true)
    assert.match(result.url, /page=42/)
    assert.equal(result.openRequest, false, 'no session id → address only')
    assert.equal((openRequests.pending(session)[0] ?? null), null)
    assert.equal((openRequests.pending('')[0] ?? null), null)
  })
})

/* ── 路由：真的把 registerHostRoutes 的 handler 调一次 ─────────────── */

/** `apply()` against a stub context, returning the route table. */
function routesOf(dataDir) {
  const routes = []
  const disposers = []
  const ctx = {
    effect(callback) {
      const dispose = callback()
      disposers.push(dispose)
      return dispose
    },
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    tools: { register: () => () => {} },
    get: () => undefined,
  }
  const app = apply(ctx, { dataDir })
  return { routes, disposers, app }
}

function exchange(url, method = 'GET', body) {
  const chunks = []
  const res = {
    statusCode: 0,
    headers: {},
    writeHead(code, headers) { this.statusCode = code; this.headers = headers ?? {}; return this },
    end(body) { if (body !== undefined) chunks.push(String(body)); this.body = chunks.join('') },
  }
  return { req: { method, url, async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body)) } }, res }
}

test('the route answers an empty queue for missing or unknown sessions', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-open-route-'))
  const { routes, disposers } = routesOf(dir)
  try {
    const route = routes.find((entry) => entry.path === OPEN_PATH)
    assert.ok(route, 'the doorbell route is registered')

    for (const url of ['/study-notes/open', '/study-notes/open?session=', '/study-notes/open?session=nobody-ever']) {
      const { req, res } = exchange(url)
      await route.handler(req, res)
      assert.equal(res.statusCode, 200)
      assert.deepEqual(JSON.parse(res.body), { ok: true, requests: [] })
    }
  } finally {
    for (const dispose of disposers) dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the route retains requests across reads and acknowledges only the matching head', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-open-route2-'))
  const { routes, disposers } = routesOf(dir)
  try {
    const route = routes.find((entry) => entry.path === OPEN_PATH)
    const session = 't-open-route-served'
    const first = openRequests.record(session, { url: '/study-notes/reader?material=m1&page=10', materialId: 'm1', page: 10 })
    const second = openRequests.record(session, { url: '/study-notes/reader?material=m1&page=42', materialId: 'm1', page: 42 })
    assert.ok(second.seq > first.seq)

    const ok = exchange(`/study-notes/open?session=${session}`)
    await route.handler(ok.req, ok.res)
    const payload = JSON.parse(ok.res.body)
    assert.deepEqual(payload.requests, [first, second])
    for (const [seq, expected] of [[second.seq, 409], [first.seq, 200], [second.seq, 200]]) {
      const ack = exchange(`/study-notes/open?session=${session}`, 'POST', { seq })
      await route.handler(ack.req, ack.res)
      assert.equal(ack.res.statusCode, expected)
    }
    assert.deepEqual(openRequests.pending(session), [])
    const invalid = exchange(`/study-notes/open?session=${session}`, 'POST', { seq: 'bad' })
    await route.handler(invalid.req, invalid.res)
    assert.equal(invalid.res.statusCode, 400)

    for (const method of ['PUT', 'DELETE']) {
      const denied = exchange(`/study-notes/open?session=${session}`, method)
      await route.handler(denied.req, denied.res)
      assert.equal(denied.res.statusCode, 405)
      assert.equal(denied.res.headers.allow, 'GET, HEAD, POST')
    }
  } finally {
    for (const dispose of disposers) dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('ringing twice retains both requests for the same material', () => {
  const session = 't-open-twice'
  openRequests.record(session, { url: '/study-notes/reader?material=m1&page=1', materialId: 'm1', page: 1 })
  const latest = openRequests.record(session, { url: '/study-notes/reader?material=m1&page=2', materialId: 'm1', page: 2 })
  assert.deepEqual(openRequests.pending(session).map(r => r.page), [1, 2])
  assert.equal(openRequests.pending(session)[1].seq, latest.seq)
})

// Old tests asserted banner wording and latest-wins behavior. Those assertions
// encoded the defect: exercise FIFO+ACK above and require a session-level consumer
// below, rather than preserving an optimistic banner inside every reader.
test('opening is consumed outside ReaderTab and acknowledged through the queue API', () => {
  const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  const body = client.slice(client.indexOf('function ReaderTab('), client.indexOf('function NotesTab('))
  assert.doesNotMatch(body, /setInterval|appliedSeq|state\.reader\.revision/)
  assert.match(client, /h\(ReaderRequestListener, /)
  assert.match(client, /createReaderConsumer/)
  assert.match(client, /acknowledge: .*sendJson/)
  assert.match(client, /registerReaderTabs/)
})

test('pending opens retain both books until ordered acknowledgements in the same session',()=>{
 const q=createOpenRequests(),a=q.record('s1',{...entry(3),materialId:'A'}),b=q.record('s1',{...entry(8),materialId:'B'})
 assert.equal(typeof q.pending,'function','queue must expose all pending requests')
 assert.deepEqual(q.pending('s1'),[a,b]);assert.deepEqual(q.pending('s1'),[a,b],'GET must not consume')
 assert.equal(q.acknowledge('s2',a.seq),false);assert.equal(q.acknowledge('s1',b.seq),false)
 assert.equal(q.acknowledge('s1',a.seq),true);assert.deepEqual(q.pending('s1'),[b]);assert.equal(q.acknowledge('s1',b.seq),true);assert.deepEqual(q.pending('s1'),[])
})
test('bounded queue refuses extra work without losing any accepted request',()=>{
 const q=createOpenRequests({limit:2}),a=q.record('s1',entry(1)),b=q.record('s2',entry(2))
 assert.equal(q.record('s1',entry(3)),null);assert.deepEqual(q.pending('s1'),[a]);assert.deepEqual(q.pending('s2'),[b])
 q.acknowledge('s1',a.seq);assert.ok(q.record('s1',entry(3)))
})

test('source-open reports queue saturation instead of claiming a navigation was accepted', async () => {
  await withBooks([{dir:'fixtures',name:'queue.md'}],async ({db,rows})=>{
    // The tool uses the process-wide doorbell; fill that actual boundary.
    const queue=openRequests
    const tool=createSourceOpenTool({db})
    const first=await runTool(tool,{materialId:rows[0].id,sessionId:'bounded',page:1})
    while (queue.record('bounded', entry(1)) !== null) {}
    const second=await runTool(tool,{materialId:rows[0].id,sessionId:'bounded',page:2})
    assert.equal(first.openRequest,true);assert.equal(second.ok,false)
    assert.equal(second.code,'open-queue-full');assert.equal(second.openRequest,false)
    assert.equal(queue.pending('bounded')[0].page,1)
    for (const request of queue.pending('bounded')) queue.acknowledge('bounded', request.seq)
  })
})
