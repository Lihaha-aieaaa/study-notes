/**
 * Host-half smoke test: `apply()` against a stub context.
 *
 * Nothing here touches a real profile — the plugin is handed a fake
 * `webServer` and a temp data directory, and the assertions are exactly the
 * two things milestone 1 promises: the figure route exists, and the reader
 * page is actually served.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { Readable } from 'node:stream'

import { apply } from '../index.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { resolveDataDir } from '../src/paths.js'
import { createReaderHandler } from '../src/reader.js'

/** A context stub recording every route, tool and disposer. */
function stubContext() {
  const routes = []
  const disposers = []
  const registeredTools = []
  return {
    routes,
    disposers,
    registeredTools,
    effect(callback) {
      const dispose = callback()
      disposers.push(dispose)
      return dispose
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    tools: {
      register(definition) {
        registeredTools.push(definition)
        return () => {}
      },
    },
  }
}

/** Minimal request/response pair for a route handler. */
function fakeExchange(url, method = 'GET') {
  const chunks = []
  const res = {
    statusCode: 0,
    headers: {},
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = headers ?? {}
      return this
    },
    end(body) {
      if (body !== undefined) chunks.push(String(body))
      this.body = chunks.join('')
    },
    destroy() {},
  }
  return { req: { method, url }, res }
}

test('apply() publishes every route and every tool', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-host-'))
  const ctx = stubContext()
  try {
    apply(ctx, { dataDir: dir })
    assert.deepEqual(
      ctx.routes.map((route) => [route.kind, route.path]),
      [
        ['prefix', '/study-notes/assets'],
        ['prefix', '/study-notes/reader'],
        // t87: the reader page's own assets (render.js + vendored KaTeX). The
        // page is HTML + inline JS, but the Markdown renderer is a real module.
        // t94: the open-request doorbell (the model asks the reader to jump).
        ['prefix', '/study-notes/open'],
        ['prefix', '/study-notes/web'],
        ['prefix', '/study-notes/note'],
        // t63: the study-mode switch is its own resource (per-session state).
        ['prefix', '/study-notes/study-mode'],
        ['prefix', '/study-notes/material'],
        ['exact', '/study-notes/selection'],
        // t4: the graph selection is a second seat with its own store, and the
        // quiz / template / graph resources back the panel's note, quiz and
        // teaching-template views.
        ['exact', '/study-notes/graph-selection'],
        ['prefix', '/study-notes/quiz'],
        ['prefix', '/study-notes/graph'],
        // t7: the token readout is one additive exact endpoint (src/usage.js).
        // Nothing above moved or was removed.
        ['exact', '/study-notes/usage'],
        ['exact', '/study-notes/sidebar-command'],
        ['exact', '/study-notes/note-context'],
      ],
    )
    for (const route of ctx.routes) assert.equal(typeof route.handler, 'function')

    assert.deepEqual(
      ctx.registeredTools.map((tool) => tool.name),
      [
        'study_note_create',
        'study_note_find',
        'study_note_open',
        'study_note_update',
        // t119：删 note（两步确认：先回读标题，再 confirmed=true）。
        'study_note_delete',
        'study_quiz_start',
        'study_source_open',
        'study_source_relink',
        'study_pipeline_run',
        // t22: the user's ordering decision needs a tool of its own.
        'study_material_order',
        // t29: the FSRS review loop.
        'study_review_queue',
        'study_review_record',
        'study_params',
        // t46: typed edges the model can edit.
        'study_graph_edge',
        // t56: read-only markdown export for Obsidian.
        'study_export_md',
        // t63: the study-mode skill text (empty when the session has it off).
        'study_skill_text',
        'study_set_language',
        'study_graph_focus',
        'study_explanation_feedback',
      ],
    )
    // Authored notes carry their body and may anchor a selection.
    const create = ctx.registeredTools.find((tool) => tool.name === 'study_note_create')
    assert.equal(create.parameters.properties.body.type, 'string')
    assert.ok(Object.hasOwn(create.parameters.properties, 'selectionId'))

    // The layout was created on activation, database included.
    assert.ok(fs.existsSync(path.join(dir, 'study-notes.db')))
    assert.ok(fs.statSync(path.join(dir, 'assets')).isDirectory())
  } finally {
    for (const dispose of ctx.disposers) dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('language tool writes the Host preference and reads it back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-language-'))
  const ctx = stubContext()
  const calls = []
  let preference = 'zh'
  ctx.get = (key) => key === 'settings' ? {
    describe: () => [{ ns: 'locale', revision: 3, value: { preference } }],
    update(ns, patch, revision) {
      calls.push({ ns, patch, revision })
      preference = patch.preference
    },
  } : undefined
  try {
    apply(ctx, { dataDir: dir })
    const tool = ctx.registeredTools.find(({ name }) => name === 'study_set_language')
    assert.deepEqual(await tool.execute({ language: 'fr' }), { ok: false, code: 'unsupported-language' })
    assert.deepEqual(await tool.execute({ language: 'en' }), { ok: true, language: 'en' })
    assert.deepEqual(await tool.execute({ language: 'en' }), { ok: true, language: 'en' })
    assert.deepEqual(calls, [{ ns: 'locale', patch: { preference: 'en' }, revision: 3 }])
  } finally {
    for (const dispose of ctx.disposers.reverse()) dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('graph focus stays in the calling session and waits for the latest UI acknowledgement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-graph-command-'))
  const ctx = stubContext()
  try {
    const { db } = apply(ctx, { dataDir: dir })
    const tool = ctx.registeredTools.find(({ name }) => name === 'study_graph_focus')
    const { handler } = ctx.routes.find(({ path }) => path === '/study-notes/sidebar-command')
    const exec = { agent: { session: { header: { id: 'one' } } } }
    assert.deepEqual(await tool.execute({ query: 'a', roots: [] }, exec), { ok: false, code: 'invalid-scope' })
    assert.deepEqual(await tool.execute({ roots: [] }), { ok: false, code: 'no-session' })

    const read = async (session) => {
      const { req, res } = fakeExchange(`/study-notes/sidebar-command?session=${session}`)
      await handler(req, res)
      return JSON.parse(res.body).command
    }
    const ack = async (sessionId, id) => {
      const { res } = fakeExchange('/study-notes/sidebar-command')
      const req = Readable.from([Buffer.from(JSON.stringify({ sessionId, id, hits: 2, drawn: 3 }))])
      req.method = 'POST'
      await handler(req, res)
      return res.statusCode
    }

    const first = tool.execute({ roots: ['A'] }, exec)
    const oldCommand = await read('one')
    assert.deepEqual(oldCommand.roots, ['A'])
    assert.equal(await read('two'), null)
    const latest = tool.execute({ query: '  gap ' }, exec)
    assert.deepEqual(await first, { ok: false, code: 'superseded' })
    const command = await read('one')
    assert.equal(command.query, 'gap')
    assert.equal(await ack('one', oldCommand.id), 409)
    assert.equal(await ack('two', command.id), 409)
    assert.equal(await ack('one', command.id), 200)
    assert.deepEqual(await latest, { ok: true, hits: 2, drawn: 3 })
    assert.equal(await read('one'), null)

    const register = (folder, title) => {
      const file = path.join(dir, folder, title + '.md')
      fs.mkdirSync(path.dirname(file))
      fs.writeFileSync(file, 'notes')
      return registerMaterial(db, file)
    }
    const firstBook = register('a', '固体物理讲义')
    const secondBook = register('b', '固体物理讲义')
    const otherBook = register('c', '固体物理讲义补充')
    assert.deepEqual(await tool.execute({ material: '讲义', roots: [] }, exec), { ok: false, code: 'invalid-scope' })
    assert.deepEqual(await tool.execute({ material: '不存在的资料' }, exec), { ok: false, code: 'no-material' })
    const ambiguous = await tool.execute({ material: '《固体物理讲义》' }, exec)
    assert.equal(ambiguous.code, 'ambiguous-material')
    assert.deepEqual(new Set(ambiguous.candidates.map((row) => row.materialId)), new Set([firstBook.id, secondBook.id]))
    assert.equal(await read('one'), null)

    for (const [material, expected] of [[secondBook.id, secondBook.id], ['讲义补充', otherBook.id]]) {
      const focused = tool.execute({ material }, exec)
      const pending = await read('one')
      assert.equal(pending.materialId, expected)
      assert.equal(await ack('one', pending.id), 200)
      assert.deepEqual(await focused, { ok: true, hits: 2, drawn: 3 })
    }
  } finally {
    for (const dispose of ctx.disposers.reverse()) dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the reader route actually serves the page', () => {
  const htmlPath = path.resolve(import.meta.dirname, '..', 'web', 'reader.html')
  const handler = createReaderHandler(htmlPath)
  const { req, res } = fakeExchange('/study-notes/reader')
  handler(req, res)
  assert.equal(res.statusCode, 200)
  assert.match(res.headers['content-type'], /text\/html/)
  assert.match(res.body, /学习笔记/)
  assert.match(res.body, /study-notes-reader/) // the postMessage channel the tab listens on
})

test('the reader route refuses anything but GET/HEAD', () => {
  const htmlPath = path.resolve(import.meta.dirname, '..', 'web', 'reader.html')
  const handler = createReaderHandler(htmlPath)
  const { req, res } = fakeExchange('/study-notes/reader', 'POST')
  handler(req, res)
  assert.equal(res.statusCode, 405)
  assert.equal(res.headers.allow, 'GET, HEAD')
})

test('the reader route reports a missing page instead of serving an empty 200', () => {
  const handler = createReaderHandler('/nonexistent/study-notes/reader.html')
  const { req, res } = fakeExchange('/study-notes/reader')
  handler(req, res)
  assert.equal(res.statusCode, 500)
  assert.match(res.body, /missing/)
})

test('the data directory precedence is config > DSH_HOME > ~/.dsh', () => {
  const env = { DSH_HOME: '/tmp/dsh-home' }
  const homedir = () => '/home/someone'
  assert.equal(resolveDataDir({ dataDir: '/tmp/explicit' }, env, homedir), path.resolve('/tmp/explicit'))
  assert.equal(resolveDataDir({}, env, homedir), path.resolve('/tmp/dsh-home', 'study-notes'))
  assert.equal(resolveDataDir({}, {}, homedir), path.resolve('/home/someone', '.dsh', 'study-notes'))
  // An empty string is "not configured", not "the process cwd".
  assert.equal(resolveDataDir({ dataDir: '   ' }, env, homedir), path.resolve('/tmp/dsh-home', 'study-notes'))
})

test('the usage route is wired all the way to ctx.get(...) seams', () => {
  // Proves index.js really hands the route the three seams: a session lookup,
  // the projection registry and the meter. Without this the endpoint would be
  // registered but always answer "拿不到".
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-host-usage-'))
  const routes = []
  const disposers = []
  const session = {
    id: 'sess-wired',
    ownEvents: () => [
      {
        type: 'assistant/message',
        seq: 0,
        data: { turn: 1, step: 1, message: { content: [{ type: 'text' }] }, stream: [], usage: { inputTokens: 40, outputTokens: 2, totalTokens: 42 } },
      },
    ],
  }
  const ctx = {
    effect(callback) {
      const dispose = callback()
      disposers.push(dispose)
      return dispose
    },
    webServer: { register: (route) => { routes.push(route); return () => {} } },
    tools: { register: () => () => {} },
    get(name) {
      if (name === 'agents') return { get: (id) => (id === 'sess-wired' ? { session } : undefined) }
      if (name === 'sessionProjections') return { stateOf: () => undefined }
      if (name === 'tokenMeter') return { measure: () => ({ totalTokens: 777, baseline: { kind: 'estimated', tokens: 700 }, surfaceTokens: 77, surfaceDeltaTokens: 0, logRevision: 1 }) }
      return undefined
    },
  }
  try {
    apply(ctx, { dataDir: dir })
    const usage = routes.find((route) => route.path === '/study-notes/usage')
    assert.ok(usage, 'usage route registered')

    const ok = fakeExchange('/study-notes/usage?session=sess-wired')
    usage.handler(ok.req, ok.res)
    const payload = JSON.parse(ok.res.body)
    assert.equal(ok.res.statusCode, 200)
    assert.equal(payload.spent.totals.totalTokens, 42, 'spend came through the agents seam')
    assert.equal(payload.spent.source, 'log-sum')
    assert.equal(payload.pressure.totalTokens, 777, 'pressure came through the tokenMeter seam')

    // A different id must not borrow the first session's numbers.
    const other = fakeExchange('/study-notes/usage?session=someone-else')
    usage.handler(other.req, other.res)
    assert.equal(other.res.statusCode, 404)
    assert.equal(JSON.parse(other.res.body).code, 'unknown-session')
  } finally {
    for (const dispose of disposers) dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('learning guidance follows the live session switch and skill reads use the calling session', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-guidance-'))
  const ctx = stubContext()
  let guidance
  ctx.on = (event, handle) => { if (event === 'agent/pre-step') guidance = handle }
  const enter = {kind: 'enter', messages: []}
  const step = (payload, turn = 1, decision = enter) => guidance({...payload, turn}, async () => decision)
  try {
    const { studyMode } = apply(ctx, { dataDir: dir })
    const caller = { agent: { session: { header: { id: 'a' } } } }
    const other = { agent: { session: { header: { id: 'b' } } } }
    assert.ok(guidance, 'host registers proactive context')
    assert.equal(await step({}), enter)
    assert.equal(await step(caller), enter)
    studyMode.set('a', { enabled: true })
    const rejected = {kind:'reject'}
    assert.equal(await step(caller, 1, rejected), rejected)
    const [context] = (await step(caller)).messages
    const hint = context.content[0].text
    assert.deepEqual(context.source, {kind:'plugin:study-notes', form:'instructions'})
    assert.equal(await step(caller), enter)
    assert.equal((await step(caller, 2)).messages.length, 1)
    studyMode.set('a', {subject:'physics'})
    assert.match((await step(caller, 2)).messages[0].content[0].text, /物理组/)
    const read = ctx.registeredTools.find(tool => tool.name === 'study_skill_text')
    assert.ok(hint.includes(read.name))
    for (const part of ['explain', 'quiz', 'split', 'sprint']) {
      assert.ok(hint.includes(part))
      assert.equal((await read.execute({ part }, caller)).part, part)
      assert.ok((await read.execute({ part }, caller)).text.length > hint.length)
    }
    assert.equal(await step(other), enter)
    assert.equal((await read.execute({ part: 'explain', sessionId: 'a' }, other)).enabled, false)
    studyMode.set('a', { enabled: false })
    assert.equal(await step(caller), enter)
  } finally {
    for (const dispose of ctx.disposers.reverse()) dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('host asks the person before saving a prerequisite, including retyping and stale approvals', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-confirm-'))
  const ctx = stubContext()
  let ask
  ctx.get = name => name === 'userQuestions' && ask ? { ask } : undefined
  try {
    const { db } = apply(ctx, { dataDir: dir })
    const edge = ctx.registeredTools.find(tool => tool.name === 'study_graph_edge')
    const { insertNote } = await import('../src/db.js')
    insertNote(db, { id: 'a', title: '基础' })
    insertNote(db, { id: 'b', title: '后续' })
    const input = { from: 'a', to: 'b', evidence: '必要步骤', origin: 'user', relation: 'prerequisite' }
    const exec = { agent: { session: { header: { id: 'lesson' } } }, callId: 'call', signal: new AbortController().signal }
    const run = action => edge.execute({ ...input, action }, exec)
    assert.equal((await run('add')).changed, 0)
    const answer = selected => ({ answers: [{ id: 'prerequisite', selected }] })
    for (const selected of [[], ['暂不添加']]) {
      ask = () => answer(selected)
      assert.equal((await run('add')).changed, 0)
    }
    assert.equal((await edge.execute({ ...input, action: 'add', relation: 'related' }, exec)).verified, true)
    ask = () => {
      db.exec("UPDATE notes SET rev = rev+1 WHERE id='a'")
      return answer(['确认前置'])
    }
    assert.equal((await run('retype')).changed, 0)
    assert.equal(db.prepare('SELECT relation FROM graph_edges').get().relation, 'related')
    ask = request => {
      assert.match(request.questions[0].question, /基础.*后续.*\n.*必要步骤/)
      assert.equal(request.agent, exec.agent)
      assert.equal(request.wait.callId, exec.callId)
      return answer(['确认前置'])
    }
    assert.equal((await run('retype')).verified, true)
    assert.equal(db.prepare('SELECT relation FROM graph_edges').get().relation, 'prerequisite')
  } finally {
    for (const dispose of ctx.disposers.reverse()) dispose()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
