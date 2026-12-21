import test from 'node:test'
import assert from 'node:assert/strict'
import { insertNote, openDatabase } from '../src/db.js'
import { deleteNote, updateNote } from '../src/notes.js'
import { recordGrade, previewGrades } from '../src/review-log.js'
import { addEdge } from '../src/graph-edges.js'
import { addDays } from '../src/fsrs.js'
import { registerTools } from '../src/tools/index.js'

const start = '2026-09-01T08:00:00.000Z'
const at = '2026-12-21T08:00:00.000Z'
const part = (noteId, steps = ['独立配平'], remaining = []) => ({ noteId, steps, remaining })
function setup(t) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  for (const id of ['a', 'b', 'c', 'd', 'new', 'learning', 'later']) {
    insertNote(db, { id, title: id, tags: [id === 'd' ? '粒子' : '核物理/衰变'], body: 'fixture', now: start })
    if (id !== 'new') recordGrade(db, { noteId: id, grade: id === 'learning' ? 1 : 4, at: id === 'later' ? at : start })
  }
  const tools = new Map()
  const state = { db, now: at, choose: q => [q.options[1].label], requests: [] }
  const ctx = {
    tools: { register(tool) { tools.set(tool.name, tool) } },
    get(name) {
      if (name !== 'userQuestions' || !state.choose) return
      return { async ask(req) {
        state.requests.push(req)
        const [q] = req.questions
        const selected = await state.choose(q)
        return { answers: [{ id: q.id, selected, custom: state.custom }] }
      } }
    },
  }
  registerTools(ctx, { db, now: () => state.now })
  state.exec = { agent: { session: { header: { id: 'isolated' } } }, signal: new AbortController().signal, callId: 'exercise' }
  state.render = value => tools.get('study_review_queue').output.render({}, value)[0].text
  state.queue = (args = {}) => tools.get('study_review_queue').execute(args, state.exec)
  state.quiz = args => tools.get('study_quiz_start').execute(args, state.exec)
  state.confirm = (fire = [part('b')]) => state.quiz({ noteId: 'a', fire })
  return state
}
function protectedData(db) {
  return ['notes', 'review_log', 'review_state', 'fsrs_active', 'fsrs_params', 'graph_edges']
    .map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all())
}
const ids = queue => queue.notes.map(n => n.noteId)

test('FIRe suggests a directed exercise but neither a link nor model evidence counts as an answer', async t => {
  const s = setup(t)
  addEdge(s.db, { origin: 'user', batchId: 'test', from: 'b', to: 'a', relation: 'prerequisite', evidence: 'energy balance' })
  addEdge(s.db, { origin: 'user', batchId: 'test', from: 'c', to: 'b', relation: 'derivation', evidence: 'independent step' })
  const raw = await s.queue({ mode: 'fsrs' })
  const list = await s.queue({ coverage: [{ noteId: 'b', skill: 'balance', evidence: 'model' }] })
  assert.deepEqual(ids(list), ids(raw))
  assert.equal(list.fire.suggestion.noteId, 'a')
  assert.deepEqual(list.fire.suggestion.related, ['b'])
  assert.equal(raw.fire, undefined)
  const before = protectedData(s.db)
  const answer = await s.confirm()
  assert.equal(s.requests.length, 1)
  assert.equal(s.requests[0].agent, s.exec.agent)
  assert.equal(s.requests[0].wait.callId, s.exec.callId)
  const list2 = await s.queue()
  assert.deepEqual(ids(list2), ids(raw).filter(id => id !== 'b'))
  assert.equal(list2.fire.formalDueTotal, raw.dueTotal)
  assert.equal(list2.dueCount, raw.dueCount - 1)
  assert.equal(list2.truncated, false)
  assert.equal(list2.fire.deferred[0].until, answer.confirmed[0].until)
  assert.deepEqual(await s.queue({ mode: 'fsrs' }), raw)
  assert.deepEqual(protectedData(s.db), before)
})

test('partial coverage, omitted angles and pending mistakes remain actionable in scope', async t => {
  const s = setup(t)
  const pending = await s.quiz({ noteId: 'c', followUp: { add: ['另一条衰变道'] } })
  s.choose = q => {
    assert.equal(q.multiSelect, true)
    return [q.options[2].label, q.options[4].label, q.options[5].label]
  }
  const result = await s.confirm([
    part('b', ['配平', '端点'], ['反冲修正']), part('c'), part('d'),
  ])
  assert.equal(result.confirmed.length, 3)
  assert.deepEqual(result.confirmed[0].remaining, ['反冲修正', '端点'])
  assert.deepEqual(result.confirmed[1].remaining, ['另一条衰变道'])
  const list = await s.queue({ scope: '核物理' })
  assert.equal(list.fire.deferred.length, 0)
  assert.deepEqual(list.notes.find(n => n.noteId === 'b').focus, {
    covered: ['配平'], remaining: ['反冲修正', '端点'], until: null,
  })
  assert.deepEqual((await s.quiz({ noteId: 'c' })).pending, pending.pending)
  assert.deepEqual(ids(await s.queue({ scope: '粒子' })), [])
  const union = await s.queue({ scope: ['核物理', '粒子'], limit: 1 })
  assert.equal(union.fire.deferred.length, 1)
  assert.equal(union.returnedCount, 1)
  assert.equal(union.remaining, list.dueCount - 1)
  assert.equal(union.truncated, true)
  assert.equal((await s.queue({ noteId: 'd' })).ratingPreview.noteId, 'd')
  assert.equal((await s.confirm([part('b', ['配平'])])).ok, false)
})

test('skip, custom input, fake confirmations, unavailable UI and cancellation write nothing', async t => {
  const s = setup(t)
  const count = () => s.db.prepare('SELECT COUNT(*) n FROM events').get().n
  const before = count()
  for (const choose of [undefined, () => [], () => ['unlisted'], q => [q.options[0].label, q.options[1].label]]) {
    s.choose = choose
    assert.equal((await s.quiz({ noteId: 'a', fire: [part('b')], confirmed: true })).ok, false)
  }
  s.choose = q => [q.options[1].label]
  s.custom = 'incomplete'
  assert.equal((await s.confirm()).ok, false)
  delete s.custom
  const ac = new AbortController()
  s.exec.signal = ac.signal
  s.choose = q => { ac.abort(); return [q.options[1].label] }
  assert.equal((await s.confirm()).ok, false)
  assert.equal(count(), before)
})

test('new, still learning, not due and main notes cannot be deferred even by the model', async t => {
  const s = setup(t)
  const result = await s.confirm(['new', 'later', 'learning'].map(id => part(id)))
  assert.deepEqual(result.skipped, ['new', 'later', 'learning'])
  for (const items of [[], [part('a')], [part('b'), part('b')], [{ noteId: 'b', steps: ['x'] }], [part('b', [])]]) {
    await assert.rejects(async () => s.confirm(items))
  }
  await assert.rejects(async () => s.quiz({ noteId: 'a', fire: [part('b')], followUp: { add: ['x'] } }))
  assert.equal(s.requests.length, 0)
})

test('do not hold a lock across the native question, or accept a stale batch', async t => {
  const s = setup(t)
  s.choose = q => {
    assert.equal(s.db.isTransaction, false)
    updateNote(s.db, 'b', { body: 'changed' })
    return [q.options[1].label]
  }
  assert.equal((await s.confirm([part('b'), part('c')])).ok, false)
  assert.deepEqual((await s.queue()).fire.deferred, [])
  s.choose = q => { recordGrade(s.db, { noteId: 'b', at, grade: 3 }); return [q.options[1].label] }
  assert.equal((await s.confirm()).ok, false)
})

test('only one postponement until direct review, expiry includes the exact due instant', async t => {
  const s = setup(t)
  const ref = previewGrades(s.db, 'b', at).options.find(x => x.grade === 3)
  const stability = s.db.prepare("SELECT stability FROM review_state WHERE note_id = 'b'").get().stability
  assert.ok(ref.intervalDays / 2 > stability)
  const until = addDays(at, stability)
  assert.equal((await s.confirm()).confirmed[0].until, until)
  s.now = new Date(Date.parse(until) - 1).toISOString()
  assert.ok(!ids(await s.queue()).includes('b'))
  s.now = until
  assert.ok(ids(await s.queue()).includes('b'))
  assert.equal((await s.confirm()).ok, false)
  const { ratingPreview } = await s.queue({ noteId: 'b' })
  recordGrade(s.db, { noteId: 'b', at: s.now, grade: 3 })
  s.now = ratingPreview.options.find(x => x.grade === 3).due
  assert.equal((await s.confirm()).ok, true)
  assert.equal(s.db.prepare("SELECT count(*) n FROM events WHERE result GLOB 'fire:*'").get().n, 1)
})

test('anchor deletion, recipient edit, new gaps and parameter switches restore visibility', async t => {
  for (const change of [
    s => deleteNote(s.db, 'a'),
    s => updateNote(s.db, 'b', { body: 'changed' }),
    s => s.quiz({ noteId: 'b', followUp: { add: ['a new gap'] } }),
    s => s.db.prepare('UPDATE fsrs_active SET activated_at = ?').run(at),
  ]) {
    const s = setup(t)
    assert.equal((await s.confirm()).ok, true)
    await change(s)
    assert.ok(ids(await s.queue()).includes('b'))
  }
})

test('a write failure rolls back every confirmation in this question', async t => {
  const s = setup(t)
  s.db.exec("CREATE TRIGGER fail_c BEFORE INSERT ON events WHEN NEW.note_id = 'c' BEGIN SELECT RAISE(ABORT, 'test'); END")
  await assert.rejects(() => s.confirm([part('b'), part('c')]))
  assert.deepEqual((await s.queue()).fire.deferred, [])
})

test('a later question can cover a missing point, but forgetting to list it cannot erase it', async t => {
  const s = setup(t)
  const initial = ['测核尺寸', '误差']
  await s.confirm([part('b', ['半衰期'], initial)])
  const incomplete = await s.quiz({ noteId: 'c', fire: [part('b', ['测核尺寸'])] })
  assert.deepEqual(incomplete.confirmed[0].remaining, ['误差'])
  assert.equal(incomplete.confirmed[0].until, null)
  const complete = await s.quiz({ noteId: 'c', fire: [part('b', ['误差'])] })
  assert.deepEqual(complete.confirmed[0].covered, ['半衰期', '测核尺寸', '误差'])
  assert.ok(complete.confirmed[0].until)
  assert.equal((await s.queue()).fire.deferred[0].noteId, 'b')
  updateNote(s.db, 'a', { body: 'earlier anchor changed' })
  assert.ok(ids(await s.queue()).includes('b'))
})

test('unavailable DSH provider and past selections cannot stand in for a new click', async t => {
  const s = setup(t)
  s.choose = () => { throw Object.assign(new Error('offline'), { code: 'NO_PROVIDER' }) }
  assert.deepEqual((await s.confirm()).confirmed, [])
  s.choose = q => {
    const label = q.options[1].label
    assert.ok(!label.endsWith('(recommended)'))
    assert.ok(q.options[1].description)
    return [label]
  }
  assert.equal((await s.confirm([part('b', ['x (recommended)'])])).ok, true)
  const scoped = await s.queue({ scope: ['核物理', '粒子'] })
  assert.equal(scoped.scope.matched, scoped.fire.formalDueTotal)
  assert.equal(scoped.scope.roots.reduce((n, r) => n + r.matched, 0), scoped.fire.formalDueTotal)
})

test('the hypothetical Good discount still caps the wait for a freshly due item', async t => {
  const s = setup(t)
  const due = s.db.prepare("SELECT due FROM review_state WHERE note_id = 'b'").get().due
  s.now = due
  const { intervalDays } = previewGrades(s.db, 'b', due).options.find(o => o.grade === 3)
  const { stability } = s.db.prepare("SELECT stability FROM review_state WHERE note_id = 'b'").get()
  assert.equal((await s.confirm()).confirmed[0].until, addDays(due, Math.min(intervalDays / 2, stability)))
})

test('plan only one shared inference per suggestion and surface a separate gap within budget', async t => {
  const s = setup(t)
  const link = (from, to, relation) => addEdge(s.db, { from, to, relation, evidence: 'fixture', origin: 'user', batchId: 'test' })
  link('c', 'a', 'prerequisite')
  link('a', 'b', 'derivation')
  link('c', 'b', 'related')
  await s.confirm([part('b', ['velocity'], ['displacement']), part('c', ['units'], ['mass excess'])])
  const list = await s.queue({ scope: '核物理', questionBudget: 2 })
  assert.equal(list.fire.suggestion.noteId, 'a')
  assert.deepEqual(list.fire.suggestion.related, ['b'])
  assert.deepEqual(list.fire.suggestion.gaps, [{ noteId: 'b', remaining: ['displacement'] }])
  assert.deepEqual(list.fire.extra, { noteId: 'c', remaining: ['mass excess'] })
  assert.equal((await s.queue({ questionBudget: 1 })).fire.extra, undefined)
  assert.equal((await s.queue({ mode: 'fsrs' })).fire, undefined)
  assert.equal((await s.queue({ scope: '粒子' })).fire.extra, undefined)
  assert.equal(list.fire.deferred.length, 0)
  assert.deepEqual(ids(list), ids(await s.queue({ scope: '核物理', mode: 'fsrs' })))
})

test('weak links and co-occurrence alone cannot propose a joint question', async t => {
  const s = setup(t)
  addEdge(s.db, { from: 'b', to: 'a', relation: 'related', evidence: 'same notation', origin: 'user', batchId: 'test' })
  const list = await s.queue()
  assert.ok(list.candidates.some(c => c.relation === 'related'))
  assert.equal(list.fire.suggestion, undefined)
  assert.equal(list.fire.extra, undefined)
})

test('a requested batch does not reuse a note across suggestions and scans past the displayed queue without leaving scope', async t => {
  const s = setup(t)
  for (const [from, to, relation] of [['a','b','derivation'],['b','c','prerequisite'],['c','d','derivation']]) {
    addEdge(s.db, {from,to,relation,evidence:'fixture',origin:'user',batchId:'test'})
  }
  const { fire } = await s.queue({ questionBudget: 2 })
  const pairs = [fire.suggestion, ...fire.more]
  assert.equal(pairs.length, 2)
  assert.equal(new Set(pairs.flatMap(p => [p.noteId,...p.related])).size, 4)
  const short = await s.queue({ limit: 1, questionBudget: 2 })
  assert.equal(short.notes.length, 1)
  assert.deepEqual(short.candidates, [])
  assert.deepEqual([short.fire.suggestion, ...short.fire.more], pairs)
  const offscreen = pairs.flatMap(p => [p.from, p.to]).filter(id => !ids(short).includes(id))
  assert.deepEqual(short.fire.references.map(n => n.noteId), offscreen)
  assert.equal(short.fire.eligibleCount, 4)
  assert.doesNotMatch(s.render(short), /undefined/)
  assert.equal(short.fire.more.length, 1)
  assert.equal((await s.queue({ limit: 1 })).fire.more, undefined)
  assert.equal((await s.queue({ limit: 2 })).fire.more.length, 1)
  assert.equal((await s.queue({ limit: 5, questionBudget: 1 })).fire.more, undefined)
  assert.deepEqual((await s.queue({ limit: 1, mode: 'fsrs' })).notes, short.notes)
  assert.equal((await s.queue({ noteId: 'a', questionBudget: 2 })).fire, undefined)
  assert.equal((await s.queue({ scope: '核物理', questionBudget: 2 })).fire.more, undefined)
})

test('the 61st due item can supply a missing skill even outside the ten-line text preview', async t => {
  const s = setup(t)
  const stamp = '2026-01-01T12:00:00.000Z'
  for (let i = 0; i < 59; i++) {
    const id = 'topic-' + i
    insertNote(s.db, { id, title: 'fixture ' + i, tags: ['course'], now: stamp })
    recordGrade(s.db, { noteId: id, at: stamp, grade: 4 })
  }
  for (const id of ['main', 'peer']) {
    insertNote(s.db, { id, title: id, tags: ['course'], now: start })
    recordGrade(s.db, { noteId: id, at: start, grade: 4 })
  }
  addEdge(s.db, { from: 'main', to: 'peer', relation: 'derivation', evidence: 'velocity', origin: 'user', batchId: 'trial' })
  const fix = { noteId: 'main', fire: [part('peer', ['velocity'], ['integrate displacement'])] }
  await s.quiz(fix)
  const list = await s.queue({ scope: 'course' })
  assert.equal(list.dueCount, 61)
  assert.ok(ids(list).indexOf('peer') >= 59)
  assert.ok(s.render(list).includes('integrate displacement'))
  assert.ok(!s.render(await s.queue({ scope: 'course', mode: 'fsrs' })).includes('integrate displacement'))
  const cut = await s.queue({ scope: 'course', limit: 5, coverage: [
    { noteId: 'peer', skill: 'velocity', evidence: 'slope' },
    { noteId: 'a', skill: 'unrelated', evidence: 'out of scope' },
  ] })
  assert.equal(cut.notes.length, 5)
  assert.equal(cut.remaining, 56)
  assert.deepEqual(cut.fire.suggestion, list.fire.suggestion)
  assert.equal(cut.fire.more, undefined)
  assert.equal(cut.fire.extra, undefined)
  assert.deepEqual(cut.fire.references.map(n => n.noteId).sort(), ['main', 'peer'])
  assert.ok(cut.fire.references.every(n => Object.keys(n).sort().join() === 'noteId,title'))
  assert.match(s.render(cut), /main \[main\] → peer \[peer\]/)
  assert.match(s.render(cut), /integrate displacement/)
  assert.doesNotMatch(s.render(cut), /undefined/)
  assert.deepEqual(cut.coverage.find(n => n.noteId === 'peer').supported, [{ skill: 'velocity', evidence: 'slope' }])
  assert.ok(!cut.coverage.some(n => n.noteId === 'a'))
  const before = protectedData(s.db)
  await s.quiz({ noteId: 'main', fire: [part('peer', ['integrate displacement'])] })
  assert.equal((await s.queue({ scope: 'course' })).dueCount, 60)
  assert.equal((await s.queue({ scope: 'course', mode: 'fsrs' })).dueCount, 61)
  assert.deepEqual(protectedData(s.db), before)
})

test('the earliest due note can lead into a derivation instead of reusing a given prerequisite', async t => {
  const s = setup(t)
  s.db.prepare("UPDATE review_state SET due = ? WHERE note_id = 'a'").run(start)
  for (const [from, to, relation] of [['c', 'a', 'prerequisite'], ['a', 'b', 'derivation']]) {
    addEdge(s.db, { from, to, relation, evidence: 'band → velocity → displacement', origin: 'user', batchId: 'test' })
  }
  const before = await s.queue({ mode: 'fsrs', scope: '核物理' })
  assert.equal(before.notes[0].noteId, 'a')
  const plan = await s.queue({ scope: '核物理', questionBudget: 1 })
  assert.deepEqual(ids(plan), ids(before))
  assert.deepEqual([plan.fire.suggestion.from, plan.fire.suggestion.to], ['a', 'b'])
  assert.equal(plan.fire.more, undefined)
  assert.equal(plan.fire.deferred.length, 0)
  assert.deepEqual(await s.queue({ mode: 'fsrs', scope: '核物理' }), before)
})

test('a large FIRe budget never fills with weak, ungraduated, future or out-of-scope links', async t => {
  const s = setup(t)
  for (const [from, relation] of [['b','related'],['new','derivation'],['learning','prerequisite'],['later','derivation'],['d','derivation']]) {
    addEdge(s.db, { from, to: 'a', relation, evidence: 'fixture', origin: 'user', batchId: 'test' })
  }
  const before = protectedData(s.db)
  const q = await s.queue({ scope: '核物理', limit: 1, questionBudget: 5 })
  assert.equal(q.fire.suggestion, undefined)
  assert.equal(q.fire.more, undefined)
  assert.equal(q.fire.extra, undefined)
  assert.equal(q.fire.references?.length ?? 0, 0)
  assert.deepEqual(protectedData(s.db), before)
})

test('a separate gap can use an empty slot but never increases the planned question count', async t => {
  const s = setup(t)
  await s.confirm([part('b', ['units'], ['mass']), part('c', ['velocity'], ['time'])])
  for (const [from,to] of [['b','a'],['c','d']]) {
    addEdge(s.db, { from,to,relation:'derivation',evidence:'fixture',origin:'user',batchId:'test' })
  }
  const q = await s.queue({limit: 1, questionBudget: 2})
  assert.equal(q.fire.more.length, 1)
  const one = await s.queue({limit: 1, questionBudget: 1})
  assert.equal(one.fire.extra, undefined)
  assert.equal(one.fire.more, undefined)
  assert.equal(q.fire.extra, undefined)
  const limited = await s.queue({scope: '核物理', limit: 1, questionBudget: 2})
  assert.equal(limited.fire.extra.noteId, 'c')
  assert.match(s.render(limited), /c \[c\].*time/)
})
