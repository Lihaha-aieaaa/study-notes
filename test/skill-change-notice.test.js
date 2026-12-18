import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createSkillChangeObserver } from '../src/skill-change-notice.js'

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-notice-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const target = path.join(dir, 'explain.v1.md')
  fs.writeFileSync(target, '第一版')
  const observe = createSkillChangeObserver(dir)
  const invoke = (name, args, run, sid = 's1') =>
    observe({ name, arguments: args, agent: { session: { header: { id: sid } } } }, run)
  return { target, invoke }
}
const ok = { isError: false, value: {}, content: [] }
test('shell editing a loaded skill emits one native notice alongside existing contexts', async t => {
  const { target, invoke } = fixture(t)
  const prior = { role: 'user', id: 'original' }
  const result = await invoke('bash', { command: 'python3 update.py ' + target }, () => {
    fs.writeFileSync(target, '第二版')
    return { ...ok, additionalContexts: [prior] }
  })
  const [first, notice] = result.additionalContexts
  assert.equal(first, prior)
  assert.deepEqual(notice.source, { kind: 'plugin:study-notes', form: 'notice' })
  assert.ok(notice.id)
  assert.match(notice.content[0].text, /讲解.*所有组/)
  assert.match(notice.content[0].text, /explain\.v1\.md/)
})
test('reading, rewriting identical bytes or editing only a repository copy creates no receipt', async t => {
  const { target, invoke } = fixture(t)
  for (const [name, args, action] of [
    ['bash', {command: 'cat ' + target}, () => fs.readFileSync(target)],
    ['write', {file_path: target}, () => fs.writeFileSync(target, '第一版')],
    ['edit', {file_path: path.join(path.dirname(target), 'repo', 'explain.v1.md')}, () => {}],
  ]) assert.equal(await invoke(name, args, () => { action(); return ok }), ok)
})
test('overlapping calls for the same file cannot attribute the write to the wrong conversation', async t => {
  const { target, invoke } = fixture(t)
  let finish
  const first = invoke('bash', {command:'cat '+target}, () => new Promise(r => {finish = r}))
  const second = await invoke('edit', {file_path:target}, () => {fs.writeFileSync(target, '并发'); return ok}, 's2')
  finish(ok)
  assert.equal(await first, ok)
  // The isolated edit may receive a receipt only if attributable to its own write.
  assert.ok(!second.additionalContexts || second.additionalContexts.length === 1)
})
test('personal-rule receipts use the persisted scope and id and ignore reads, duplicates and failures', async t => {
  const { invoke } = fixture(t)
  const save = { action: 'save_rule', entry: {skill:'quiz', scope:'physics', id:17}, changed:true, ok:true }
  const call = value => invoke('study_explanation_feedback', {action:value.action}, () => ({...ok,value}))
  const result = await call(save)
  assert.match(result.additionalContexts[0].content[0].text, /出题.*物理组.*#17/)
  for (const v of [{...save, changed:false}, {...save, ok:false}, {ok:true, action:'list'}])
    assert.equal((await call(v)).additionalContexts, undefined)
  assert.match((await call({ ok:true, action:'remove_rule', skill:'quiz', scope:'physics', ruleId:17 })).additionalContexts[0].content[0].text, /撤回.*出题.*物理组.*#17/)
})

test('changing the capture trigger emits a receipt once and only after the store accepts it', async t => {
  const { invoke } = fixture(t)
  const { createExplanationFeedbackStore } = await import('../src/explanation-feedback.js')
  const { createExplanationFeedbackTool } = await import('../src/tools/explanation-feedback.js')
  const store = createExplanationFeedbackStore(':memory:')
  t.after(() => store.close())
  const tool = createExplanationFeedbackTool(store)
  const messages = [{ role: 'user', id: 'u1', source: {kind:'user'}, content:[{type:'text', text:'只有我说「以后」才记录学习习惯。'}] }]
  const exec = {agent:{session:{header:{id:'s1'},deriveMessages:()=>messages}}}
  const args = {action:'set_capture', trigger:'以后'}
  const save = () => invoke(tool.name, args, async () => ({...ok, value: await tool.execute(args, exec)}))
  const first = await save()
  assert.equal(store.captureTrigger(), '以后')
  assert.match(first.additionalContexts[0].content[0].text, /以后/)
  assert.equal((await save()).additionalContexts, undefined)
})

test('skill receipts follow the delivered page and session group, including separate and truncated reads', async t => {
  const { invoke } = fixture(t)
  const { createStudySkillTool } = await import('../src/tools/study-skill.js')
  const { createMemoryStudyModeStore, SKILL_MAX_CHARS } = await import('../src/study-mode.js')
  const store = createMemoryStudyModeStore()
  const files = new Map([['sprint.v1.md','精讲内容'], ['physics.v1.md','物理口径'], ['math.v1.md','数学口径']])
  const read = createStudySkillTool({store, skillsDir:'.', readFile:file => files.get(path.basename(file))})
  const run = async (part, sid = 'test') => {
    const args = part ? {part} : {}
    const value = await read.execute(args, {agent:{session:{header:{id:sid}}}})
    const result = await invoke(read.name, args, () => ({ ...ok, value, content: read.output.render(args, value) }), sid)
    const context = result.additionalContexts?.[0]
    if (context) assert.deepEqual(context.source, {kind:'plugin:study-notes', form:'snapshot'})
    return { value, notice: context?.content[0]?.text }
  }
  assert.equal((await run('sprint')).notice, undefined)
  for (const [subject, label] of [['physics','物理'],['math','数学']]) {
    store.set('test',{enabled:true,subject})
    const {value,notice} = await run('sprint')
    assert.ok(value.text.includes(label+'口径'))
    assert.equal(notice, '已读取：按题精讲 · '+label+'组')
  }
  for (const part of [undefined, 'unknown', 'explain']) assert.equal((await run(part)).notice, undefined)
  files.set('sprint.v1.md', '文'.repeat(SKILL_MAX_CHARS-1))
  assert.match((await run('sprint')).notice, /已读取.*按题精讲.*数学组.*未附学科补充/)
  assert.equal((await run('subject')).notice, '已读取：学科补充 · 数学组')
  files.set('sprint.v1.md', '文'.repeat(SKILL_MAX_CHARS+1))
  const partial = await run('sprint')
  assert.equal(partial.value.truncated, true)
  assert.match(partial.notice, /部分读取.*按题精讲.*未附学科补充/)
  assert.equal((await run('sprint','other')).notice, undefined)
})
