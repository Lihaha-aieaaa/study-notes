import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { insertNote, openDatabase } from '../src/db.js'
import { ensureDefaultParams } from '../src/review-log.js'
import { addEdge } from '../src/graph-edges.js'
import { createMemoryStudyModeStore } from '../src/study-mode.js'
import { createToolDefinitions } from '../src/tools/index.js'

const now = '2026-12-19T09:00:00.000Z'

function setup(t) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  for (const [id, title, tag, body] of [
    ['p', 'Particle lifetime', '粒子/寿命', '能量宽度'],
    ['n', '核衰变', '核物理/寿命', '衰变律及测核尺寸'],
    ['a', '21 cm', '天文/谱线', '自然宽度与布居数'],
    ['x', '光度', '天文/第三章', '无直接联系'],
  ]) insertNote(db, { id, title, tags: [tag], body, now })
  for (const [from, to] of [['p', 'n'], ['n', 'a']]) {
    addEdge(db, { from, to, relation: 'related', evidence: '独立比较', origin: 'user', batchId: 'seed', now })
  }
  const store = createMemoryStudyModeStore()
  store.set('on', { enabled: true, subject: 'physics' })
  const tools = createToolDefinitions({ db, paths: {}, selections: {}, now: () => now,
    studyMode: { store, skillsDir: path.join(import.meta.dirname, '..', 'skills') } })
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n
  // The existing queue initializes FSRS defaults on first use. Measure against an initialized profile.
  ensureDefaultParams(db, { now })
  const start = changes()
  const tool = name => tools.find(t => t.name === name)
  return { db, tool, unchanged: () => assert.equal(changes(), start) }
}

test('formula guidance follows the active teaching skill and keeps recall out of the question', async t => {
  const { tool, unchanged } = setup(t)
  const skill = tool('study_skill_text')
  const read = async (part, sessionId = 'on') => skill.output.render({}, await skill.execute({ sessionId, part }))[0].text
  for (const part of ['explain', 'sprint', 'quiz']) {
    const prompt = await read(part)
    assert.match(prompt, /随卷公式表/)
    assert.match(prompt, /未核实.*待核实/)
    assert.match(prompt, /现场推出/)
  }
  assert.match(await read('quiz'), /泄露解法.*答后/)
  for (const part of ['graph','split','subject']) assert.doesNotMatch(await read(part), /仅该问给/)
  assert.doesNotMatch(await read('quiz', 'off'), /仅该问给/)
  unchanged()
})

test('skill lookup is scoped to enabled sessions, one hop plus requested concepts, and read only', async t => {
  const { tool, unchanged } = setup(t)
  const skill = tool('study_skill_text')
  const input = { anchorNoteId: 'p', part: 'explain', sessionId: 'on' }
  const linked = await skill.execute(input)
  assert.deepEqual(linked.links.notes.map(n => n.noteId).sort(), ['n', 'p'])
  for (const part of ['explain', 'sprint', 'quiz', 'split']) {
    const result = await skill.execute({ ...input, part, concepts: ['自然宽度', 'ＬＩＦＥＴＩＭＥ'] })
    assert.deepEqual(result.links.notes.map(n => n.noteId).sort(), ['a', 'n', 'p'])
    assert.match(skill.output.render({}, result)[0].text, /自然宽度与布居数/)
  }
  assert.equal((await skill.execute({ ...input, sessionId: 'off' })).links, undefined)
  assert.equal((await skill.execute({ ...input, part: 'graph' })).links, undefined)
  assert.equal((await skill.execute({ ...input, anchorNoteId: '' })).links, undefined)
  unchanged()
})

test('a crowded course cannot hide another course, and truncated text hits never hide direct links', async t => {
  const { db, tool } = setup(t)
  for (let i = 0; i < 30; i++) {
    const id = 'extra' + i
    insertNote(db, { id, now, tags: ['粒子/衰变'], title: '宽度 ' + i })
    addEdge(db, { from: 'n', to: id, relation: 'related', evidence: '比较', origin: 'user', batchId: 'seed', now })
  }
  const skill = tool('study_skill_text')
  const input = { part: 'explain', sessionId: 'on', concepts: ['宽度'] }
  const { links } = await skill.execute(input)
  assert.ok(links.truncated)
  assert.ok(links.notes.some(n => n.noteId === 'a'))
  assert.equal((await skill.execute({ ...input, anchorNoteId: 'n' })).links.notes.length, 33)
})

test('joint work respects selected scope, due time and limit without transitively merging, recording or dropping notes', async t => {
  const { db, tool } = setup(t)
  db.prepare("UPDATE review_state SET due = '2030-01-01' WHERE note_id = 'x'").run()
  const queue = tool('study_review_queue')
  const old = await queue.execute({})
  const before = db.prepare('SELECT total_changes() AS n').get().n
  const evidence = '用另一种推导得到衰变常数及其倒数'
  const result = await queue.execute({ questionBudget: 1, coverage: [
    { noteId: 'p', skill: '平均寿命', evidence },
    { noteId: 'n', skill: '衰变率', evidence },
    { noteId: 'n', skill: '核尺寸' },
    { noteId: 'x', skill: '光度', evidence },
  ] })
  assert.deepEqual(result.notes, old.notes)
  assert.equal(result.returnedCount, 3)
  assert.equal(result.questionBudget, 1)
  assert.deepEqual(result.candidates.filter(c => c.from).map(c => [c.from, c.to]), [['p', 'n'], ['n', 'a']])
  assert.deepEqual(result.candidates.find(c => c.leaf === '寿命').members.sort(), ['n', 'p'])
  assert.equal(result.coverage.filter(n => n.supported.length).length, 2)
  assert.deepEqual(result.coverage.find(n => n.noteId === 'n').pending, ['核尺寸'])
  assert.match(queue.output.render({}, result)[0].text, /待练 核尺寸/)
  assert.equal((await queue.execute({ limit: 1 })).candidates.length, 0)
  assert.equal((await queue.execute({ scope: ['粒子', '天文'] })).candidates.length, 0)
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n, before)
})

test('no standalone or model-supplied approval can create prerequisites or change an edge type', async t => {
  const { tool, unchanged } = setup(t)
  const edge = tool('study_graph_edge')
  for (const [action, to] of [['add', 'a'], ['retype', 'n']]) {
    const result = await edge.execute({ action, from: 'p', to, relation: 'prerequisite', evidence: '必要条件', origin: 'user', confirmed: true })
    assert.equal(result.changed, 0)
    assert.match(edge.output.render({}, result)[0].text, /未确认/)
  }
  unchanged()
})

test('a matching formula stays whole and long excerpts fall back to the note without cutting a formula', async t => {
  const { db, tool } = setup(t)
  const formula = '在总衰变率恒定并忽略其他展宽时，由平均寿命换成频率域自然全宽的关系为 Δν = 1/(2πτ)。'
  insertNote(db, { id: 'formula', title: '指数过程', body: '前言。' + formula, now })
  insertNote(db, { id: 'long', title: '更多资料', body: '长'.repeat(1500) + formula, now })
  const result = await tool('study_skill_text').execute({ sessionId: 'on', part: 'explain', concepts: ['自然全宽'] })
  assert.equal(result.links.notes.find(n => n.noteId === 'formula').excerpt, formula)
  assert.equal(result.links.notes.find(n => n.noteId === 'long').excerpt, '')
})

test('a different method can support multiple skills, without inferring unlisted dependencies', async t => {
  const { tool, unchanged } = setup(t)
  const queue = tool('study_review_queue')
  const input = { noteId: 'n', coverage: [
    { noteId: 'n', skill: '速率', evidence: '对数图斜率' },
    { noteId: 'n', skill: '速率', evidence: '量纲复核' },
    { noteId: 'n', skill: '测核尺寸' },
  ] }
  const { coverage } = await queue.execute(input)
  assert.deepEqual(coverage[0].pending, ['测核尺寸'])
  assert.deepEqual(coverage[0].supported, [{ skill: '速率', evidence: '对数图斜率、量纲复核' }])
  unchanged()
})

test('a quiz anchor surfaces direct graph links even with one due slot, without scheduling or loading neighboring notes', async t => {
  const { db, tool } = setup(t)
  db.prepare("UPDATE review_state SET due = '2030-01-01' WHERE note_id IN ('p','a')").run()
  db.prepare("UPDATE review_state SET due = '2026-11-01' WHERE note_id = 'n'").run()
  db.prepare("UPDATE notes SET tags = ? WHERE id = 'x'").run('["天文/寿命"]')
  addEdge(db, { from: 'p', to: 'x', relation: 'derivation', evidence: '二跳', origin: 'user', batchId: 'seed', now })
  const changes = () => db.prepare('SELECT total_changes() AS n').get().n
  const before = changes()
  const exec = { agent: { session: { header: { id: 'on' } } } }
  const queue = tool('study_review_queue')
  const single = await queue.execute({ limit: 1 })
  assert.deepEqual(single.notes.map(n => n.noteId), ['n'])
  assert.deepEqual(single.candidates, [])
  const read = tool('study_quiz_start')
  const result = await read.execute({ noteId: 'n' }, exec)
  assert.deepEqual(result.links, [
    { from: 'p', to: 'n', relation: 'related', evidence: '独立比较', title: 'Particle lifetime' },
    { from: 'n', to: 'a', relation: 'related', evidence: '独立比较', title: '21 cm' },
  ])
  assert.deepEqual(JSON.parse(read.output.render({}, result)[0].text).links, result.links)
  assert.deepEqual(await queue.execute({ limit: 1 }), single)
  assert.equal(changes(), before)
})

test('a shared due date or label supplies no graph link and study mode never leaks across sessions', async t => {
  const { db, tool, unchanged } = setup(t)
  const quiz = tool('study_quiz_start')
  const exec = id => ({ agent: { session: { header: { id } } } })
  const input = { noteId: 'n' }
  const bare = await quiz.execute(input)
  assert.equal(bare.links, undefined)
  const linked = await quiz.execute(input, exec('on'))
  assert.equal(linked.links.length, 2)
  assert.deepEqual(await quiz.execute(input, exec('off')), bare)
  assert.deepEqual(linked.ratingPreview, bare.ratingPreview)
  assert.equal((await quiz.execute({ noteId: 'x' }, exec('on'))).links, undefined)
  unchanged()
  // Same leaf, same due time, even a structural edge. No manual relation.
  db.prepare("UPDATE notes SET tags = ? WHERE id = 'x'").run('["天文/寿命"]')
  db.prepare("INSERT INTO graph_edges (from_note,to_note,basis,origin,created_at) VALUES ('n','x','tag:寿命','tag',?)").run(now)
  assert.equal((await quiz.execute({ noteId: 'x' }, exec('on'))).links, undefined)
})

test('only quiz guidance offers the optional Codex handoff, without invoking a provider', async t => {
  const { tool, unchanged } = setup(t)
  const skill = tool('study_skill_text')
  for (const part of ['quiz', 'split', 'explain', 'sprint', 'graph', 'subject', '']) {
    const value = await skill.execute({ part, sessionId: 'on' })
    const rendered = skill.output.render({}, value)[0].text
    assert.equal(rendered.includes('subagent_codex'), part === 'quiz')
  }
  assert.equal((await skill.execute({ part: 'quiz', sessionId: 'off' })).text, '')
  unchanged()
})


test('saving a combined exercise and confirming its main grade leave every other schedule untouched', async t => {
  const { db, tool } = setup(t)
  const exec = { agent: { session: { header: { id: 'on' } } } }
  const otherStates = () => db.prepare("SELECT * FROM review_state WHERE note_id <> 'n' ORDER BY note_id").all()
  const before = otherStates()
  const quiz = tool('study_quiz_start')
  const { links, ratingPreview } = await quiz.execute({ noteId: 'n' }, exec)
  assert.equal(links.length, 2)
  const saved = await quiz.execute({ noteId: 'n', questions: [{
    kind: '推导', prompt: '已知指数衰变的半衰期 T，求平均寿命和相应的能量宽度。',
    answer: '平均寿命为 T / ln 2，能量宽度为 ħ ln 2 / T。',
  }] }, exec)
  assert.equal(saved.questionCount, 1)
  assert.equal(saved.links, undefined)
  const grades = () => db.prepare('SELECT note_id FROM review_log').all().map(row => row.note_id)
  assert.deepEqual(grades(), [])
  const result = await tool('study_review_record').execute({ noteId: 'n', grade: 3, confirmed: true }, exec)
  assert.equal(result.verified, true)
  assert.equal(result.nextDue, ratingPreview.options[2].due)
  assert.deepEqual(grades(), ['n'])
  assert.deepEqual(otherStates(), before)
})

test('skill results survive the host JSON round trip for concept hits, anchors and untagged notes', async t => {
  const { db, tool } = setup(t)
  insertNote(db, { id: 'u', title: '电子的谱端点', body: '电子动能上限', now })
  const skill = tool('study_skill_text')
  for (const part of ['quiz', 'explain', 'sprint', 'split']) {
    const result = await skill.execute({ sessionId: 'on', part, anchorNoteId: 'p', concepts: ['谱端点'] })
    assert.deepEqual(result.links.notes.map(note => note.noteId).sort(), ['n', 'p', 'u'])
    const linked = result.links.notes.find(note => note.noteId === 'n')
    assert.equal(linked.edge.from, 'p')
    assert.equal(linked.edge.to, 'n')
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
  }
  const byConcept = await skill.execute({ sessionId: 'on', part: 'quiz', concepts: ['谱端点'] })
  assert.equal(byConcept.links.notes[0].noteId, 'u')
  assert.deepEqual(JSON.parse(JSON.stringify(byConcept)), byConcept)
})

test('step help uses only the current teaching agent’s optional multi-select tool', async t => {
  const { tool, unchanged } = setup(t)
  const skill = tool('study_skill_text')
  const read = async (part, names, sessionId = 'on') => {
    const exec = { agent: { session: { header: { id: sessionId } } }, toolSet: { view: () => new Set(names) } }
    const value = await skill.execute({ part }, exec)
    return skill.output.render({}, value)[0].text
  }
  const ask = ['ask_user_question']
  for (const part of ['explain', 'sprint', 'quiz']) {
    const prompt = await read(part, ask)
    assert.match(prompt, /ask_user_question/)
    assert.match(prompt, /multi_select.*true/)
    assert.doesNotMatch(prompt, /study_quiz_next/)
    assert.doesNotMatch(await read(part, []), /ask_user_question/)
  }
  assert.doesNotMatch(await read('split', ask), /ask_user_question/)
  assert.doesNotMatch(await read('quiz', ask, 'off'), /ask_user_question/)
  assert.match(await read('quiz', [...ask, 'study_quiz_next']), /study_quiz_next/)
  unchanged()
})
