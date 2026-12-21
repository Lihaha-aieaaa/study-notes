import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { insertNote, openDatabase } from '../src/db.js'
import { createStudyModeStore } from '../src/study-mode.js'
import { registerTools } from '../src/tools/index.js'

const now = () => '2026-12-21T00:00:00.000Z'
const prepare = { action: 'prepare', scope: 'physics', noteIds: ['a'], request: 'numbers' }
const take = { action: 'take', scope: 'physics' }
const tick = () => new Promise(resolve => setImmediate(resolve))
const agent = id => ({ id, session: { header: { id } } })
function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sn-next-'))
  const store = createStudyModeStore({ file: join(dir, 'mode.json') })
  const db = openDatabase(':memory:')
  const tools = new Map(), events = new Map(), runs = []
  const providers = new Set(['spawn', 'codex'])
  const disabled = new Set()
  const service = {
    getProvider: name => providers.has(name),
    resolveMaxDepth: () => 2,
    async startActivation(spec) {
      assert.equal(spec.delivery, 'caller')
      const { promise, resolve } = Promise.withResolvers()
      const run = { ...spec, result: promise, async dispose() { run.stopped = true },
        finish(text) { resolve({ stopReason: 'completed', output: [{ type: 'text', text }] }) } }
      runs.push(run)
      return run
    },
  }
  const ctx = {
    get: name => name === 'subagents' ? service : undefined,
    on(name, fn) { events.set(name, fn); return () => events.delete(name) },
    tools: {
      get: name => !disabled.has(name),
      register(def, opts) { tools.set(def.name, { def, ...opts }); return () => tools.delete(def.name) },
      guard(fn) { ctx.check = fn; return () => { delete ctx.check } },
    },
  }
  const dispose = registerTools(ctx, { db, now, studyMode: { store, skillsDir: fileURLToPath(new URL('../skills/', import.meta.url)) } })
  t.after(() => { dispose(); db.close(); rmSync(dir, { recursive: true }) })
  insertNote(db, { id: 'a', body: 'group velocity', title: 'wavepacket', tags: ['physics/bands'], now: now() })
  const tool = tools.get('study_quiz_next')
  const exec = (id = 'main') => ({ agent: agent(id), signal: new AbortController().signal })
  const run = (args, id) => tool.def.execute(args, exec(id))
  store.set('main', { enabled: true, subject: 'physics' })
  const review = async writer => {
    const result = run({ action: 'review', request: 'check' }, writer.childId)
    runs.at(-1).finish('reviewed')
    await result
  }
  return { tool, store, exec, ctx, run, review, runs, providers, disabled, db, events, dispose }
}

test('requires study mode and local delegation even on a direct call', async t => {
  const s = setup(t)
  assert.ok(s.tool.when(s.exec()))
  assert.equal(s.tool.when(s.exec('plain')), false)
  assert.equal((await s.run(prepare, 'plain')).status, 'unavailable')
  s.providers.delete('spawn')
  assert.equal(s.tool.when(s.exec()), false)
  assert.equal((await s.run(prepare)).status, 'unavailable')
  s.providers.add('spawn')
  s.disabled.add('subagent')
  assert.equal(s.tool.when(s.exec()), false)
  assert.equal((await s.run(prepare)).status, 'unavailable')
  assert.equal(s.runs.length, 0)
})

test('no Codex provider or tool: allow self-check but never reroute explicit requests', async t => {
  const s = setup(t)
  for (const providerMissing of [true, false]) {
    if (providerMissing) s.providers.delete('codex')
    else { s.providers.add('codex'); s.disabled.add('subagent_codex') }
    assert.ok(s.tool.when(s.exec()))
    assert.equal((await s.run({ ...prepare, reviewer: 'codex' })).status, 'unavailable')
    assert.equal((await s.run(prepare)).reviewer, 'self')
    const writer = s.runs.at(-1)
    assert.equal(s.tool.when(s.exec(writer.childId)), false)
    await assert.rejects(s.run({ action: 'review', request: 'no' }, writer.childId))
    writer.finish('question')
    await tick()
    const result = await s.run(take)
    assert.equal(result.reviewed, false)
    assert.equal(result.reviewer, 'self')
  }
  assert.deepEqual(s.runs.map(r => r.provider), ['spawn','spawn'])
})

test('independent review uses a separate restricted sibling and survives Codex shutdown', async t => {
  const s = setup(t)
  await s.run({ ...prepare, reviewer: 'independent' })
  assert.equal((await s.run({ ...prepare, request: 'new' })).reviewer, 'independent')
  const writer = s.runs.at(-1)
  const review = s.run({ action: 'review', request: 'check', reviewer: 'codex' }, writer.childId)
  const reader = s.runs.at(-1)
  assert.equal(reader.parent, writer.parent)
  assert.equal(reader.provider, 'spawn')
  assert.equal(reader.maxDepth, writer.maxDepth)
  assert.notEqual(reader.childId, writer.childId)
  assert.ok(s.ctx.check({ ...s.exec(reader.childId), name: 'study_quiz_next', arguments: { action: 'review' } }))
  s.events.get('subagent/provider-removed')('codex')
  reader.finish('check')
  await review
  writer.finish('ok')
  await tick()
  assert.equal((await s.run(take)).reviewer, 'independent')
})

test('draft is silent, checked, isolated, single use and never touches history', async t => {
  const s = setup(t)
  const rows = () => ['quiz_sets', 'review_state', 'review_log', 'notes', 'events'].map(k => s.db.prepare('select * from '+k).all())
  const before = rows()
  assert.equal((await s.run(prepare)).status, 'preparing')
  const [writer] = s.runs
  assert.equal(writer.provider, 'spawn')
  const child = s.exec(writer.childId)
  assert.ok(s.tool.when(child))
  for (const name of ['study_review_record', 'study_quiz_start', 'send_message', 'bash', 'subagent']) {
    assert.ok(s.ctx.check({ ...child, name }))
    assert.equal(s.ctx.check({ ...s.exec(), name }), undefined)
  }
  assert.equal((await s.run(take)).status, 'preparing')
  await s.review(writer)
  assert.equal(s.runs[1].provider, 'codex')
  writer.finish('question')
  await tick()
  s.store.set('other', { enabled: true, subject: 'physics' })
  assert.equal((await s.run(take, 'other')).status, 'empty')
  const result = await s.run(take)
  assert.equal(result.draft, 'question')
  assert.equal(result.reviewed, true)
  assert.equal((await s.run(take)).status, 'empty')
  assert.deepEqual(rows(), before)
})

test('replace aborts both tasks and late results cannot win', async t => {
  const s = setup(t)
  await s.run(prepare)
  const [old] = s.runs
  const review = s.run({ action: 'review', request: 'a' }, old.childId)
  await tick()
  await s.run({ ...prepare, request: 'symbols' })
  assert.ok(old.stopped && s.runs[1].stopped)
  const current = s.runs[2]
  await s.review(current)
  current.finish('new')
  s.runs[1].finish('late')
  await review
  old.finish('old')
  await tick()
  assert.equal((await s.run(take)).draft, 'new')
})

test('switches, cancellation, agent teardown and provider removal retire work', async t => {
  const s = setup(t)
  for (const end of [
    () => s.run({ action: 'cancel' }),
    () => s.store.set('main', { enabled: false }),
    () => s.store.set('main', { subject: 'math' }),
    () => s.store.clear('main'),
    () => s.events.get('agent/disposed')(s.exec()),
    () => s.events.get('subagent/provider-removed')('codex'),
  ]) {
    await s.run(prepare)
    const writer = s.runs.at(-1)
    await end()
    assert.ok(writer.stopped)
    s.store.set('main', { enabled: true, subject: 'physics' })
    assert.equal((await s.run(take)).status, 'empty')
  }
  await s.run(prepare)
  s.dispose()
  assert.ok(s.runs.at(-1).stopped)
})

test('do not deliver unchecked, revised, out of scope or rescheduled work', async t => {
  const s = setup(t)
  assert.equal((await s.run({ ...prepare, scope: 'chemistry' })).status, 'stale')
  await s.run(prepare)
  s.runs.at(-1).finish('no review')
  await tick()
  assert.equal((await s.run(take)).status, 'failed')
  for (const change of ['scope', 'revision', 'grade']) {
    await s.run(prepare)
    const writer = s.runs.at(-1)
    await s.review(writer)
    writer.finish('question')
    await tick()
    if (change === 'revision') s.db.exec('UPDATE notes SET rev = rev + 1')
    if (change === 'grade') s.db.exec("UPDATE review_state SET due = '2027-01-01T00:00:00Z'")
    assert.equal((await s.run(change === 'scope' ? { ...take, scope: 'other' } : take)).status, 'stale')
  }
})
