import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { insertNote, openDatabase } from '../src/db.js'
import { createStudyModeStore } from '../src/study-mode.js'
import { createQuizStartTool } from '../src/tools/quiz-start.js'
import { registerTools } from '../src/tools/index.js'

const now = () => '2026-12-21T00:00:00.000Z'
const prepare = { action: 'prepare', scope: 'physics', noteIds: ['a'], request: 'numbers' }
const take = { action: 'take', scope: 'physics' }
const submission = (question = 'question') => ({
  action:'review', request:'check', question, solution:'reference', steps:['projection', 'mixing'],
})
const approved = JSON.stringify({accepted:true})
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
  const review = async (writer, question) => {
    const result = run(submission(question), writer.childId)
    runs.at(-1).finish(approved)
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
    assert.ok(s.tool.when(s.exec(writer.childId)))
    assert.ok(s.ctx.check({...s.exec(writer.childId),name:'bash'}))
    await assert.rejects(s.run({ action: 'review', request: 'no' }, writer.childId))
    await s.run(submission(),writer.childId)
    writer.finish('ok')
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
  const review = s.run({ ...submission(), reviewer: 'codex' }, writer.childId)
  const reader = s.runs.at(-1)
  assert.equal(reader.parent, writer.parent)
  assert.equal(reader.provider, 'spawn')
  assert.equal(reader.maxDepth, writer.maxDepth)
  assert.notEqual(reader.childId, writer.childId)
  assert.ok(s.ctx.check({ ...s.exec(reader.childId), name: 'study_quiz_next', arguments: { action: 'review' } }))
  s.events.get('subagent/provider-removed')('codex')
  reader.finish(approved)
  await review
  writer.finish('ok')
  await tick()
  assert.equal((await s.run(take)).reviewer, 'independent')
})

test('plan is silent, checked, isolated, single use and never touches history', async t => {
  const s = setup(t)
  const rows = () => ['quiz_sets', 'review_state', 'review_log', 'notes', 'events'].map(k => s.db.prepare('select * from '+k).all())
  const before = rows()
  assert.equal((await s.run(prepare)).status, 'preparing')
  const [writer] = s.runs
  assert.equal(writer.provider, 'spawn')
  assert.match(writer.prompt[0].text, /给式标为练习提示/)
  const child = s.exec(writer.childId)
  assert.ok(s.tool.when(child))
  for (const name of ['study_review_record', 'study_quiz_start', 'send_message', 'bash', 'subagent']) {
    assert.ok(s.ctx.check({ ...child, name }))
    assert.equal(s.ctx.check({ ...s.exec(), name }), undefined)
  }
  assert.equal((await s.run(take)).status, 'preparing')
  await s.review(writer)
  assert.equal(s.runs[1].provider, 'codex')
  assert.match(s.runs[1].prompt[0].text, /给式是否泄题/)
  writer.finish('question')
  await tick()
  s.store.set('other', { enabled: true, subject: 'physics' })
  assert.equal((await s.run(take, 'other')).status, 'empty')
  const result = await s.run(take)
  assert.equal(result.plan, 'check')
  assert.equal(result.question,'question')
  assert.equal('draft' in result, false)
  assert.equal('latestAttempt' in result, false)
  assert.equal(result.reviewTarget, 'question')
  assert.equal(result.reviewed, true)
  assert.equal((await s.run(take)).status, 'empty')
  assert.deepEqual(rows(), before)
})

test('replace aborts both tasks and late results cannot win', async t => {
  const s = setup(t)
  await s.run(prepare)
  const [old] = s.runs
  const review = s.run(submission('a'), old.childId)
  await tick()
  await s.run({ ...prepare, request: 'symbols' })
  assert.ok(old.stopped && s.runs[1].stopped)
  const current = s.runs[2]
  await s.review(current, 'new')
  current.finish('new')
  s.runs[1].finish(approved)
  await review
  old.finish('old')
  await tick()
  assert.equal((await s.run(take)).question, 'new')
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

test('background writer gets compact exam evidence with old gaps, and changed evidence invalidates its plan', async t => {
  const s = setup(t)
  const quiz = createQuizStartTool({ db:s.db, now })
  const record = task => quiz.execute({ noteId:'a', examEvidence:{ add:[
    { course:'CMP', topic:'oscillation', sources:['private-ref'], formulaSupport:'interval', task },
  ] } })
  await record('derive-period')
  await quiz.execute({ noteId:'a', followUp:{ add:['direction-error'] } })
  await s.run({ ...prepare, reviewer:'self' })
  const [writer] = s.runs
  const text = writer.prompt[0].text
  assert.ok(text.includes('derive-period') && text.includes('direction-error'))
  assert.ok(!text.includes('private-ref'))
  await s.run(submission(), writer.childId)
  writer.finish('draft')
  await tick()
  await record('evaluate-only')
  assert.equal((await s.run(take)).status, 'stale')
})

test('take attaches the current gaps, without rerunning the planner or assuming a resolved gap is mastery', async t => {
  const s = setup(t)
  const update = followUp => createQuizStartTool({ db:s.db, now }).execute({ noteId:'a', followUp })
  const initial = await update({ add:['frequency'] })
  await s.run({ ...prepare, reviewer:'self' })
  const [planner] = s.runs
  assert.ok(planner.prompt[0].text.includes('frequency'))
  const latest = await update({ resolved:[initial.pending[0].id], add:['velocity sign'] })
  await s.run({...submission(), request:'Use the same band with a reversed field'}, planner.childId)
  planner.finish('ok')
  await tick()
  const attempt = 'velocity known, sign needed a hint'
  const value = await s.run({ ...take, request:attempt })
  assert.equal(value.latestAttempt, attempt)
  assert.equal(value.status, 'ready')
  assert.equal(value.plan, 'Use the same band with a reversed field')
  assert.deepEqual(value.practice, [{noteId:'a', pending:latest.pending}])
  assert.equal(value.reviewed, false)
  assert.equal(s.runs.length, 1)
})

test('new partial FIRe coverage travels with the plan, a fully deferred target cannot be served', async t => {
  const s = setup(t)
  const { mountNextQuiz } = await import('../src/tools/quiz-next.js')
  const store = s.store
  let row = { noteId:'a', reviews:2, due:now() }
  let tool
  const ctx = { ...s.ctx, tools:{ ...s.ctx.tools, register(def) { tool=def; return () => {} } } }
  const dispose = mountNextQuiz(ctx, {db:s.db, studyMode:{store, skillsDir:fileURLToPath(new URL('../skills/',import.meta.url))}},
    async () => ({notes:row ? [row] : []}))
  t.after(dispose)
  const runChild = (args, id) => tool.execute(args,s.exec(id))
  const run = args => runChild(args)
  const plan = async () => {
    await run({ ...prepare, reviewer:'self' })
    await runChild(submission('use velocity to compare directions'),s.runs.at(-1).childId)
    s.runs.at(-1).finish('ok')
    await tick()
  }
  await plan()
  const focus = { covered:['differentiate band'], remaining:['direction'], until:null }
  row = {...row,focus}
  assert.deepEqual((await run(take)).practice, [{noteId:'a',focus}])
  await plan()
  row = null
  assert.equal((await run(take)).status, 'stale')
})

async function reserve(s, reviewer = 'self', question = 'a + b') {
  await s.run({ ...prepare, reviewer })
  const writer = s.runs.at(-1)
  if (reviewer === 'self') await s.run(submission(question), writer.childId)
  else await s.review(writer, question)
  writer.finish('private completion, never publish this')
  await tick()
  return s.run(take)
}

test('publish by id only once, no private key before reveal, and current answer survives preparing next', async t => {
  const s = setup(t)
  const item = await reserve(s)
  assert.ok(item.questionId)
  assert.equal(JSON.stringify(item).includes('reference'), false)
  const publish = { action: 'publish', questionId: item.questionId }
  const reveal = { action: 'explain', questionId: item.questionId }
  assert.equal((await s.run(reveal)).status, 'empty')
  s.store.set('other', { enabled: true, subject: 'physics' })
  assert.equal((await s.run(publish, 'other')).status, 'empty')
  const out = await s.run(publish)
  assert.equal(out.status, 'published')
  const card = s.tool.def.output.presentationMeta(publish, out).studyQuiz
  assert.equal(card.markdown, 'a + b')
  assert.ok(!JSON.stringify(out).includes('reference'))
  assert.ok(!s.tool.def.output.render(publish, out)[0].text.includes('a + b'))
  assert.equal((await s.run(publish)).status, 'empty')
  await s.run(prepare)
  const answer = await s.run(reveal)
  assert.equal(answer.card.markdown, 'reference')
  assert.deepEqual(answer.card.steps, submission().steps)
  s.store.set('main', { enabled: true, subject: 'math' })
  assert.equal((await s.run(reveal)).status, 'empty')
})

test('patch is literal and anchored, external review checks the exact revision, refusal cannot publish', async t => {
  const s = setup(t)
  const item = await reserve(s, 'codex', 'a + a = ?')
  const patch = { action: 'publish', questionId: item.questionId, edits: [{ before: 'a', after: 'b' }] }
  assert.equal((await s.run(patch)).status, 'ambiguous')
  patch.edits = [{ before: 'a + a', after: '$b$ + $b$' }]
  patch.steps = ['new']
  patch.solution = 'twice b'
  const pending = s.run(patch)
  await tick()
  const reader = s.runs.at(-1)
  assert.equal(reader.provider, 'codex')
  assert.ok(reader.prompt[0].text.includes('$b$ + $b$ = ?'))
  assert.ok(reader.prompt[0].text.includes('twice b'))
  reader.finish(JSON.stringify({ accepted: false, feedback: 'insufficient' }))
  const refusal = await pending
  assert.equal(refusal.status, 'revise')
  assert.equal((await s.run({ action: 'publish', questionId: item.questionId })).status, 'stale')
  const retry = s.run({ ...patch, questionId: refusal.questionId, edits: [{ before: '?', after: '? (b = 3)' }], solution: '6' })
  await tick()
  s.runs.at(-1).finish(approved)
  const final = await retry
  assert.equal(final.status, 'published')
  assert.notEqual(final.questionId, item.questionId)
  assert.equal(final.card.markdown, '$b$ + $b$ = ? (b = 3)')
  assert.equal(final.card.reviewer, 'codex')
  const answer = await s.run({ action: 'explain', questionId: final.questionId })
  assert.equal(answer.card.markdown, '6')
  assert.deepEqual(answer.card.steps, ['new'])
})

test('a changed note or concurrent replacement cannot publish an obsolete reservation', async t=>{
  const s = setup(t)
  const item = await reserve(s)
  s.db.exec('UPDATE notes SET rev = rev + 1')
  assert.equal((await s.run({ action: 'publish', questionId: item.questionId })).status, 'stale')
  const second = await reserve(s, 'independent')
  const pending = s.run({ action: 'publish', questionId: second.questionId, edits: [{ before: 'a', after: 'b' }] })
  await tick()
  const reader = s.runs.at(-1)
  await s.run(prepare)
  reader.finish(approved)
  assert.equal((await pending).status, 'stale')
})

test('re-review uses the current learning goal, no personal answer or obsolete goal crosses the boundary', async t => {
  const s = setup(t)
  await s.run(prepare)
  const writer = s.runs[0]
  const accepted = s.run({ ...submission(), request: 'derive-energy' }, writer.childId)
  s.runs.at(-1).finish(approved)
  await accepted
  writer.finish('done')
  await tick()
  const { questionId } = await s.run({ ...take, request: 'private student answer' })
  const draft = await s.run({ action: 'take', questionId })
  assert.equal(draft.solution, 'reference')
  const pending = s.run({ action: 'publish', questionId, request: 'energy-given', edits: [{ before: 'question', after: 'given energy' }] })
  await tick()
  const reader = s.runs.at(-1)
  assert.match(reader.prompt[0].text, /energy-given/)
  assert.doesNotMatch(reader.prompt[0].text, /derive-energy|private student answer/)
  reader.finish(approved)
  assert.equal((await pending).status, 'published')
})

test('implicit scope is session-local and a full rewrite cannot bypass re-review', async t => {
  const s = setup(t)
  await s.run(prepare)
  const writer = s.runs[0]
  await s.review(writer)
  writer.finish('done')
  await tick()
  const item = await s.run({ action: 'take' })
  assert.equal(item.status, 'ready')
  const publish = { action: 'publish', questionId: item.questionId }
  assert.equal((await s.run({ ...publish, question: 'replacement' })).status, 'use_edits')
  const results = await Promise.all([s.run(publish), s.run(publish)])
  assert.deepEqual(results.map(r => r.status).sort(), ['busy', 'published'])
  await s.run({ action: 'cancel' })
  assert.equal((await s.run({ action: 'explain', questionId: item.questionId })).status, 'empty')
})

test('review failure cannot silently downgrade or reuse a submitted answer', async t => {
  const s = setup(t)
  const item = await reserve(s, 'codex')
  const result = s.run({ action: 'publish', questionId: item.questionId, edits: [{ before: 'b', after: 'c' }] })
  await tick()
  s.runs.at(-1).finish('not a verdict')
  const failed = await result
  assert.equal(failed.status, 'failed')
  assert.equal((await s.run({ action: 'publish', questionId: failed.questionId })).status, 'revise')
  assert.equal((await s.run({ action: 'explain', questionId: failed.questionId })).status, 'empty')
})
