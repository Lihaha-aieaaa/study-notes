import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { createExplanationFeedbackStore } from '../src/explanation-feedback.js'
import { createExplanationFeedbackTool } from '../src/tools/explanation-feedback.js'

const user = (id, text, kind = 'user') => ({ id, role: 'user', source: { kind }, content: [{ type: 'text', text }] })
const answer = { id: 'assistant-1', role: 'assistant', content: [{ type: 'text', text: '先换元，再代回。' }] }
const exec = (id, messages) => ({ agent: { session: { header: { id }, deriveMessages: () => messages } } })
const correction = { action: 'record', kind: 'correction', quote: '换元这一步讲得太跳，请补上。', change: '补了换元的中间步骤。' }

function open(t) {
  const dir = mkdtempSync(join(tmpdir(), 'study-explanation-feedback-'))
  const file = join(dir, 'feedback.sqlite')
  const store = createExplanationFeedbackStore(file)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { file, store, run: createExplanationFeedbackTool(store).execute }
}

test('records the verified quote with its session and reply and does not duplicate a retried tool call', async (t) => {
  const { run } = open(t)
  const turn = exec('s1', [answer, user('u2', correction.quote), user('ctx', 'Host context', 'plugin')])
  const first = await run(correction, turn)
  assert.equal(first.ok, true)
  assert.deepEqual(
    { quote: first.entry.quote, sessionId: first.entry.sessionId, messageId: first.entry.messageId, replyId: first.entry.replyId },
    { quote: correction.quote, sessionId: 's1', messageId: 'u2', replyId: 'assistant-1' },
  )
  assert.equal((await run({ ...correction, change: '重试时生成的摘要。' }, turn)).entry.change, correction.change)
  assert.equal((await run({ action: 'list' }, exec('s2', [user('u3', '查一下最近的讲解反馈')]))).entries.length, 1)
})

test('rejects invented quotes, host context as a quote, and a correction before the first answer', async (t) => {
  const { run } = open(t)
  const turn = exec('s1', [answer, user('u2', '普通追问'), user('ctx', correction.quote, 'plugin')])
  assert.equal((await run(correction, turn)).code, 'quote-not-in-current-message')
  assert.equal((await run(correction, exec('s1', [user('u1', correction.quote)]))).code, 'no-previous-explanation')
  assert.deepEqual((await run({ action: 'list' }, turn)).entries, [])
})

test('keeps a stated future preference and a withdrawal across store reopen', async (t) => {
  const { run, store, file } = open(t)
  const quote = '以后讲公式，先说适用条件。'
  const result = await run({ action: 'record', kind: 'preference', quote }, exec('s1', [user('u1', quote)]))
  assert.equal(result.entry.kind, 'preference')
  assert.equal(result.entry.replyId, null)
  store.close()

  const reopened = createExplanationFeedbackStore(file)
  t.after(() => reopened.close())
  const tool = createExplanationFeedbackTool(reopened)
  const request = exec('s2', [user('u2', '撤回刚才那条讲解偏好。')])
  assert.equal((await tool.execute({ action: 'list' }, request)).entries[0].quote, quote)
  assert.equal((await tool.execute({ action: 'withdraw', id: result.entry.id, quote }, request)).code, 'quote-not-in-current-message')
  assert.equal((await tool.execute({ action: 'withdraw', id: result.entry.id, quote: '撤回刚才那条讲解偏好。' }, request)).ok, true)
  reopened.close()
  assert.deepEqual((await tool.execute({ action: 'list' }, request)).entries, [])
})

test('records feedback independently by skill and keeps legacy feedback in explain', async (t) => {
  const { store, run } = open(t)
  const text = '出题请给数据表，拆分请按学习目标分。'
  const turn = exec('s1', [user('u1', text)])
  const quiz = await run({ action: 'record', skill: 'quiz', kind: 'preference', quote: '出题请给数据表' }, turn)
  const split = await run({ action: 'record', skill: 'split', kind: 'preference', quote: '拆分请按学习目标分' }, turn)
  assert.equal(quiz.entry.skill, 'quiz')
  assert.equal(split.entry.skill, 'split')
  assert.notEqual(quiz.entry.id, split.entry.id)
  assert.deepEqual(store.list({ limit: 20, skill: 'explain' }), [])
  assert.deepEqual((await run({ action: 'list', skill: 'quiz' })).entries.map(row => row.id), [quiz.entry.id])
})

test('adopts, revises and withdraws one rule at a time without modifying a skill file', async (t) => {
  const { store, run, file } = open(t)
  const { createStudySkillTool } = await import('../src/tools/study-skill.js')
  const { createMemoryStudyModeStore } = await import('../src/study-mode.js')
  const display = { explain: '讲解', quiz: '出题', split: '拆分' }
  const rules = { explain: '先交代公式的适用条件。', quiz: '给出计算所需的数据表。', split: '按独立学习目标划分。' }
  const entries = {}
  for (const [skill, rule] of Object.entries(rules)) {
    const quote = `把这条写入${display[skill]} skill：${rule}`
    const cmd = { action: 'save_rule', skill, quote, rule, confirmed: true }
    entries[skill] = (await run(cmd, exec('s1', [user('u-'+skill, quote)]))).entry
    assert.ok(entries[skill])
    assert.equal((await run(cmd, exec('s1', [user('u-'+skill, quote)]))).entry.id, entries[skill].id)
    const duplicate = await run(cmd, exec('s1', [user('u-copy-'+skill, quote)]))
    assert.equal(duplicate.entry.id, entries[skill].id)
  }

  store.close()
  const restored = createExplanationFeedbackStore(file)
  t.after(() => restored.close())
  const mode = createMemoryStudyModeStore()
  mode.set('fresh', { enabled: true })
  const read = createStudySkillTool({ store: mode, skillsDir: '/virtual', readFile: () => '技能正文', skillFeedback: restored })
  for (const [skill, rule] of Object.entries(rules)) {
    const result = await read.execute({ sessionId: 'fresh', part: skill })
    assert.ok(result.text.includes(rule))
    for (const other of Object.keys(rules).filter(key => key !== skill)) assert.ok(!result.text.includes(rules[other]))
  }
  assert.ok(!(await read.execute({ sessionId: 'fresh' })).text.includes(rules.explain))
  assert.equal((await read.execute({ sessionId: 'off', part: 'explain' })).text, '')

  const manage = createExplanationFeedbackTool(restored)
  const revised = '先交代适用条件，再推导公式。'
  const request = '确认采纳这条规则'
  const proposal = { ...answer, content: [{ type: 'text', text: `拟修改（讲解 #${entries.explain.id}）：${revised}` }] }
  const change = { action: 'save_rule', skill: 'explain', ruleId: entries.explain.id, rule: revised, quote: request, confirmed: true }
  const result = await manage.execute(change, exec('s2', [proposal, user('revise', request)]))
  assert.equal(result.entry.id, entries.explain.id)
  assert.ok(!(await read.execute({ sessionId: 'fresh', part: 'explain' })).text.includes(rules.explain))
  assert.ok((await read.execute({ sessionId: 'fresh', part: 'explain' })).text.includes(revised))
  const remove = `撤回出题规则 #${entries.quiz.id}`
  assert.equal((await manage.execute({ action: 'remove_rule', skill: 'quiz', ruleId: entries.quiz.id, quote: remove, confirmed: true }, exec('s2', [user('remove', remove)]))).ok, true)
  assert.ok(!(await read.execute({ sessionId: 'fresh', part: 'quiz' })).text.includes(rules.quiz))
  assert.ok((await read.execute({ sessionId: 'fresh', part: 'split' })).text.includes(rules.split))
})

test('a regular question, fabricated text or wrong-skill ID cannot change a long-term rule', async (t) => {
  const { run, store } = open(t)
  const rule = '先交代公式的适用条件。'
  const ordinary = '这一步再详细一点。'
  const params = { action: 'save_rule', skill: 'explain', rule, quote: ordinary, confirmed: true }
  assert.equal((await run(params, exec('s1', [answer, user('u1', ordinary)]))).code, 'rule-not-confirmed')
  const ask = '确认采纳'
  assert.equal((await run({ ...params, quote: ask }, exec('s1', [answer, user('u2', ask)]))).code, 'rule-not-confirmed')
  assert.deepEqual(store.rules('explain'), [])
  const explicit = `把这条写入讲解 skill：${rule}`
  const accepted = await run({ ...params, quote: explicit }, exec('s1', [user('u3', explicit)]))
  assert.equal(accepted.ok, true)
  const feedbackOnly = `撤回讲解反馈 #${accepted.entry.id}`
  assert.equal((await run({ action: 'remove_rule', skill: 'explain', confirmed: true, ruleId: accepted.entry.id, quote: feedbackOnly }, exec('s1', [user('u-feedback', feedbackOnly)]))).code, 'rule-not-confirmed')
  const wrong = `撤回出题规则 #${accepted.entry.id}`
  assert.equal((await run({ action: 'remove_rule', skill: 'quiz', confirmed: true, ruleId: accepted.entry.id, quote: wrong }, exec('s1', [user('u4', wrong)]))).code, 'rule-not-found')
  assert.equal(store.rules('explain')[0].rule, rule)
})

test('migrates old feedback IDs and their sequence without treating feedback as adopted rules', (t) => {
  const { store, file } = open(t)
  const database = new DatabaseSync(file)
  database.exec(`CREATE TABLE explanation_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, quote TEXT NOT NULL, change TEXT,
    session_id TEXT NOT NULL, message_id TEXT NOT NULL, reply_id TEXT, created_at TEXT NOT NULL, UNIQUE(session_id, message_id)
  );
  INSERT INTO explanation_feedback VALUES (1, 'preference', '原讲解反馈', NULL, 's1', 'old', NULL, '2026-01-01');
  INSERT INTO explanation_feedback VALUES (8, 'preference', '已撤回', NULL, 's1', 'deleted', NULL, '2026-01-01');
  DELETE FROM explanation_feedback WHERE id = 8;`)
  database.close()
  assert.deepEqual(store.list({ limit: 20 }).map(({ id, skill, quote }) => ({ id, skill, quote })), [
    { id: 1, skill: 'explain', quote: '原讲解反馈' },
  ])
  assert.deepEqual(store.rules('explain'), [])
  assert.equal(store.record({ kind: 'preference', quote: '下一条', change: null, sessionId: 's1', messageId: 'new', replyId: null }).id, 9)
})

test('rejects ambiguous confirmations and a rule exceeding the existing skill budget', async (t) => {
  const { store } = open(t)
  const { SKILL_MAX_CHARS } = await import('../src/study-mode.js')
  const tool = createExplanationFeedbackTool(store, () => SKILL_MAX_CHARS - 1)
  const rule = '核实参数。'
  const direct = `把这条写入讲解 skill：${rule}`
  const cmd = { action: 'save_rule', skill: 'explain', rule, quote: direct, confirmed: true }
  const run = (args, text, previous = answer) => tool.execute(args, exec('s1', [previous, user('u1', text)]))
  assert.equal((await run(cmd, direct)).code, 'skill-budget-exceeded')
  const negative = '先不要' + direct
  assert.equal((await run({ ...cmd, quote: negative }, negative)).code, 'rule-not-confirmed')
  const multiple = { ...answer, content: [{ type: 'text', text: `拟采纳（讲解）：${rule}\n拟采纳（讲解）：给一个例子。` }] }
  assert.equal((await run({ ...cmd, quote: '好' }, '好', multiple)).code, 'rule-not-confirmed')
  assert.deepEqual(store.rules('explain'), [])
})

test('general teaching directions add or revise a single stable ID; an unconfirmed proposal cannot be presented as confirmed', async t => {
  const { run, store } = open(t)
  const act = (text, rule, id, skill = 'explain', confirmed) => run({ action: 'save_rule', skill, ruleId: id, quote: text, rule, confirmed }, exec('live', [user('turn', text)]))
  const text = '讲解时注意把图放回对应段落。'
  const first = await act(text, text)
  assert.equal(first.ok, true)
  const update = '讲解配图时也要解释箭头。'
  const merged = '讲解时把图放回对应段落，并解释图中的箭头。'
  assert.equal((await act(update, merged, first.entry.id)).entry.id, first.entry.id)
  assert.deepEqual(store.rules('explain').map(x => x.rule), [merged])
  for (const text of ['这次讲解时注意用红色。', '如果我说「以后讲解时画图」，会发生什么？', '以后讲解时先画图，但别记成规则。', '讲解时要画图吗？']) {
    assert.equal((await act(text, text, undefined, 'explain', true)).ok, false, text)
  }
  assert.equal((await act('讲解时注意用图。','讲解时注意用图。',undefined,'quiz',true)).ok, false)
  const { formatSkillPreferences } = await import('../src/study-mode.js')
  assert.match(formatSkillPreferences(store.rules('explain')), new RegExp('#'+first.entry.id+' '))
})

test('capture trigger is local, shared by all skills, survives reopen, and is editable in conversation', async t => {
  const { run, store, file } = open(t)
  const call = (args, text) => run({ ...args, quote: text }, exec('live', [user('u',text)]))
  const configure = (trigger, text) => call({action:'set_capture',trigger},text)
  assert.equal((await configure('以后','只有我说「以后」才把习惯记进 skill。')).ok,true)
  store.close()
  assert.equal((await run({action:'list',skill:'split'})).captureTrigger,'以后')
  const save = (text,skill) => call({action:'save_rule',skill,rule:text},text)
  assert.equal((await save('拆分时注意让推导完整。','split')).ok,false)
  assert.equal((await save('以后出题时给出常数表。','quiz')).ok,true)
  assert.equal((await call({action:'save_rule',skill:'explain',rule:'解释“以后”的意思。',confirmed:true},'这次讲解时注意解释“以后”的意思。')).ok,false)
  assert.equal((await configure('随缘','如果有人说只有出现「随缘」才记录呢？')).ok,false)
  assert.equal((await configure('','恢复默认的规则记录方式，通用习惯直接记。')).ok,true)
  assert.equal((await save('拆分时注意让推导完整。','split')).ok,true)
})

test('an ordinary edit naming the skill and real ID changes only that existing rule', async t => {
  const { run, store } = open(t)
  const create = '出题时注意给单位。'
  const args = { action:'save_rule',skill:'quiz' }
  const first = await run({...args,rule:create,quote:create},exec('s',[user('create',create)]))
  const rule = '每个数值都注明单位。'
  const text = `把出题 #${first.entry.id} 改成：${rule}`
  const result = await run({...args,confirmed:true,ruleId:first.entry.id,rule,quote:text},exec('s',[user('edit',text)]))
  assert.equal(result.ok,true)
  assert.deepEqual(store.rules('quiz').map(entry=>[entry.id,entry.rule]),[[first.entry.id,rule]])
})

test('uses the actual current user turn for routine writes and preserves the scope of a new habit', async t => {
  const { run,store }=open(t)
  const talk = (args,text) => run(args,exec('live',[answer,user('u',text)]))
  assert.equal((await talk({action:'set_capture',trigger:''},'把学习笔记的采纳条件恢复默认，通用习惯直接记。')).ok,true)
  const only='讲解时注意：讲到虚构的「青杉算例」就先在标题写“样例 A”。'
  const saved=await talk({action:'save_rule',skill:'explain',rule:only},only)
  assert.equal(saved.entry.rule,only)
  const args={action:'save_rule',skill:'explain',ruleId:saved.entry.id,rule:'讲解青杉算例时，标题写样例 B。'}
  assert.equal((await talk(args,'讲解时注意把青杉算例的标题改成样例 B。')).entry.id,saved.entry.id)
  assert.equal((await talk({...args,quote:'把青杉算例的标题改成样例 B。'},'把学习笔记的采纳条件恢复默认，通用习惯直接记。')).ok,false)
  assert.equal(store.rules('explain').length,1)
})

test('typographic quotes in the user turn survive a model sending ASCII quotes', async t => {
  const {run}=open(t)
  const actual='讲解时注意：标题写“样例 A”。'
  const typed=actual.replace(/[“”]/gu,'"')
  const result=await run({action:'save_rule',skill:'explain',quote:typed,rule:typed},exec('s',[user('u',actual)]))
  assert.equal(result.entry?.rule,actual)
})

test('changes capture conditions using the behaviour itself without a preset name', async t => {
  const {run}=open(t)
  async function configure(trigger,text) {
    return run({action:'set_capture',trigger},exec('s',[user('u',text)]))
  }
  assert.equal((await configure('以后','只有我说「以后」才记录学习习惯。')).captureTrigger,'以后')
  assert.equal((await configure('','只有我说「以后」才记录学习习惯。')).ok,false)
  assert.equal((await configure('','通用习惯直接记，这次的要求只用这次。')).captureTrigger,'')
  assert.equal((await configure('','我希望讲解出题这类通用偏好你直接保存。')).ok,true)
})

test('group membership follows the selected skill group and global rules survive switches', async t => {
  const { store } = open(t)
  let active = 'physics'
  const tool = createExplanationFeedbackTool(store, () => 0, () => active)
  const turn = text => exec('s', [user('u', text)])
  const save = (text, extra = {}) => tool.execute({ action: 'save_rule', skill: 'explain', rule: text, ...extra }, turn(text))
  const common = await save('讲解时注意解释新名词。')
  const physics = await save('物理的讲解链条要从头到尾。')
  assert.equal(common.ok, true)
  assert.equal(physics.ok, true)
  assert.equal(physics.entry.scope, 'physics')
  const list = async () => (await tool.execute({ action: 'list', skill: 'explain' }, turn('列出规则'))).rules.map(r => r.id)
  assert.deepEqual(await list(), [common.entry.id, physics.entry.id])
  active = 'math'
  assert.deepEqual(await list(), [common.entry.id])
  assert.equal((await save('讲解时注意把例子讲细。', { ruleId: physics.entry.id })).ok, false)
  assert.equal((await save('天文组的讲解要引用波段。', { scope: 'astronomy' })).ok, false)
  active = 'physics'
  assert.deepEqual(await list(), [common.entry.id, physics.entry.id])
})

test('old numbered rules migrate to all groups with their autoincrement high water mark', t => {
  const { file, store } = open(t)
  const old = new DatabaseSync(file)
  old.exec(`CREATE TABLE skill_preferences(id INTEGER PRIMARY KEY AUTOINCREMENT,skill TEXT NOT NULL,rule TEXT NOT NULL,session_id TEXT NOT NULL,message_id TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(skill,rule));
    INSERT INTO skill_preferences VALUES(8,'explain','old','s','m','old-date'),(12,'quiz','unused','s','m','old-date');
    DELETE FROM skill_preferences WHERE id=12`)
  old.close()
  assert.equal(store.rules('explain','math')[0].scope, '')
  assert.equal(store.rules('explain','physics')[0].id, 8)
  const write = (scope,rule) => store.saveRule({scope,rule,skill:'explain',sessionId:'s',messageId:'m'}, () => true)
  assert.equal(write('physics','same').entry.id,13)
  assert.equal(write('math','same').entry.id,14)
  assert.deepEqual(store.rules('explain','physics').map(r=>r.id),[8,13])
})

test('a recurring correction can become a concise quiz rule without a trigger or explicit confirmation', async t => {
  const { run, store } = open(t)
  const text = '最低的应该是 3 吧？这次又是只讲了记号和含义就让我做检查题，短时间内第二次了。'
  const rule = '检查题用到的判据要在讲解中交代清楚。'
  const result = await run({ action: 'save_rule', skill: 'quiz', rule }, exec('study', [answer, user('u', text)]))
  assert.equal(result.ok, true)
  const revised = '检查题所用判据应先讲清，并交代它的适用条件。'
  const next = await run({ action: 'save_rule', skill: 'quiz', ruleId: result.entry.id, rule: revised, quote: text }, exec('study', [user('u2', text)]))
  assert.equal(next.entry.id, result.entry.id)
  assert.deepEqual(store.rules('quiz').map(entry => entry.rule), [revised])
  assert.deepEqual(store.rules('explain'), [])
})

test('an opted-in trigger reports the specific condition; an unset trigger allows contextual feedback', async t => {
  const { run } = open(t)
  const ask = (args, text) => run(args, exec('study', [user('feedback', text)]))
  await ask({action:'set_capture', trigger:'收下'}, '只有我说「收下」才记习惯。')
  const save = {action:'save_rule', skill:'split', rule:'定义和对应的反例放在同一条笔记。'}
  const response = await ask(save, '又把定义和反例拆开了。')
  assert.equal(response.code, 'capture-trigger-missing')
  assert.equal(response.captureTrigger, '收下')
  assert.equal((await ask(save, '收下。又把定义和反例拆开了。')).ok, true)
})
