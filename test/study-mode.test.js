/**
 * t63：学习模式按**会话**开关 + 按学科注入 skill 文本。
 *
 * 用户 2026-11-08 的硬要求：能即时开关，而且**不能污染普通编程会话**。
 * 所以这个文件里最要紧的两条断言是：
 * 1. 默认（以及关闭时）注入文本是**空串**——普通对话什么都不加；
 * 2. 状态按会话 id 存，切会话互不影响，重开还在。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  CROSS_CUTTING_RED_LINES,
  DEFAULT_SUBJECT,
  SKILL_INDEX_MAX_CHARS,
  SKILL_MAX_CHARS,
  SKILL_SKELETONS,
  SKILL_SUBJECTS,
  buildSkillIndex,
  buildSkillInjection,
  createStudyModeStore,
  createMemoryStudyModeStore,
  extractWhenToUse,
  injectionForSession,
  normalizeSubject,
  readSkillPart,
} from '../src/study-mode.js'

/** 16 字窗口：目录里不许出现任何一篇正文的连续片段。 */
const WINDOW = 16
function sharedWindows(text, source) {
  const hits = []
  const haystack = String(source ?? '')
  const needle = String(text ?? '')
  for (let index = 0; index + WINDOW <= needle.length; index += 1) {
    const window = needle.slice(index, index + WINDOW)
    if (haystack.includes(window)) hits.push(window)
  }
  return hits
}
import { STUDY_MODE_PATH, createStudyModeHandler } from '../src/study-mode-route.js'
import { createToolDefinitions } from '../src/tools/index.js'

const SKILLS_DIR = path.join(import.meta.dirname, '..', 'skills')

/** A temp dir for the state file. */
function withTempDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-mode-'))
  try {
    return body({ dir, file: path.join(dir, 'study-mode.json') })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Drive the route handler the way the Host does. */
async function callRoute(handler, method, url, body) {
  const chunks = []
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
  const req = {
    method,
    url,
    headers: { 'content-type': 'application/json' },
    on() {},
    async *[Symbol.asyncIterator]() {
      if (payload !== null) yield payload
    },
  }
  const res = {
    statusCode: 0,
    setHeader() {},
    writeHead(code) { this.statusCode = code },
    end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)) },
    write(chunk) { if (chunk) chunks.push(Buffer.from(chunk)) },
  }
  await handler(req, res)
  return { status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
}

test('the state is per session, survives a restart, and defaults to off', () => {
  withTempDir(({ file }) => {
    const first = createStudyModeStore({ file, now: () => 'T1' })
    assert.deepEqual(first.get('s1'), { enabled: false, subject: DEFAULT_SUBJECT }, '默认关闭')
    first.set('s1', { enabled: true, subject: 'physics' })
    first.set('s2', { enabled: false, subject: 'math' })
    assert.deepEqual(first.get('s1'), { enabled: true, subject: 'physics' })
    assert.deepEqual(first.get('s2'), { enabled: false, subject: 'math' }, '两个会话互不影响')
    assert.deepEqual(first.get('s3'), { enabled: false, subject: DEFAULT_SUBJECT })

    // 插件重开（新 store 读同一个文件）→ 状态还在。
    const second = createStudyModeStore({ file, now: () => 'T2' })
    assert.deepEqual(second.get('s1'), { enabled: true, subject: 'physics' })
    assert.deepEqual(second.sessions(), ['s1', 's2'])

    // 非法学科回落到通用；空会话 id 不会写出一个 "" 键。
    assert.equal(second.set('s1', { subject: '生物' }).subject, DEFAULT_SUBJECT)
    assert.throws(() => second.set('', { enabled: true }), /会话 id/)
  })
})

test('the skill files are the source: four skeletons plus one subject layer', () => {
  // 2026-11-30：quiz 出 v2（加「答题窗口」），v1 留档不参与注入。
  assert.deepEqual(SKILL_SKELETONS.map((entry) => entry.file), ['explain.v1.md', 'quiz.v4.md', 'split.v2.md', 'graph.v1.md', 'innovation.v1.md', 'sprint.v1.md'])
  assert.ok(fs.existsSync(path.join(SKILLS_DIR, 'quiz.v1.md')), '旧版必须留档可回滚')
  assert.deepEqual(SKILL_SUBJECTS.map((entry) => entry.id), ['physics', 'math', 'general'])
  for (const entry of [...SKILL_SKELETONS, ...SKILL_SUBJECTS]) {
    assert.ok(fs.existsSync(path.join(SKILLS_DIR, entry.file)), `${entry.file} 必须存在`)
  }
  assert.equal(normalizeSubject('math'), 'math')
  assert.equal(normalizeSubject('chemistry'), DEFAULT_SUBJECT)
})

test('off means empty — a normal coding session gets nothing injected', () => {
  const index = buildSkillIndex({ enabled: false, subject: 'physics', skillsDir: SKILLS_DIR })
  assert.equal(index.text, '')
  assert.equal(index.chars, 0)
  assert.equal(index.truncated, false)
  assert.deepEqual(index.parts, [])
  assert.match(index.note, /不注入任何 skill/)

  // 没给学科、没给开关：同样是空的；老名字也走同一条路。
  assert.equal(buildSkillIndex({ skillsDir: SKILLS_DIR }).text, '')
  assert.equal(buildSkillInjection({ skillsDir: SKILLS_DIR }).text, '')
})

test('turning study mode on injects an index (≤800 chars), not the full texts', () => {
  const index = buildSkillIndex({ enabled: true, subject: 'physics', skillsDir: SKILLS_DIR })
  assert.equal(index.enabled, true)
  assert.equal(index.kind, 'index')
  assert.equal(index.subject, 'physics')
  assert.equal(index.subjectLabel, '物理')
  assert.ok(index.chars <= SKILL_INDEX_MAX_CHARS, `目录必须 ≤ ${SKILL_INDEX_MAX_CHARS} 字，实际 ${index.chars}`)
  assert.equal(index.truncated, false)
  // 四篇 + 学科各一行，带文件名、版本与「怎么取全文」。
  for (const part of index.parts) {
    assert.ok(index.text.includes(part.file), `${part.file} 要在目录里`)
    assert.ok(index.text.includes(`part:"${part.takes}"`), `${part.file} 要写清怎么取全文`)
    assert.match(part.version, /^v\d+$/)
    if (part.takes === 'subject') {
      // 学科行故意不引原文（开头那段是正文），只给名字 + 怎么取。
      assert.equal(part.whenToUse, '')
    } else {
      assert.ok(part.whenToUse.length > 0, `${part.file} 的「什么时候用」抽到了吗`)
      assert.ok(index.text.includes(part.whenToUse), '抽到的句子要真的写进目录')
    }
  }
  assert.equal(index.parts.length, SKILL_SKELETONS.length + 1, '四篇骨架 + 一份学科')
  // 三条跨篇硬红线都在。
  for (const line of CROSS_CUTTING_RED_LINES) {
    assert.ok(index.text.includes(line.slice(0, 12)), `红线要在目录里：${line}`)
  }
  // 当前学科与「怎么取学科补充」写清楚。
  assert.match(index.text, /当前学科：物理/)
  assert.match(index.text, /part:"subject"/)

  // 换学科 → 目录变（学科文件名与学科名都变）。
  const math = buildSkillIndex({ enabled: true, subject: 'math', skillsDir: SKILLS_DIR })
  assert.notEqual(math.text, index.text)
  assert.ok(math.text.includes('math.v1.md'))
  assert.equal(math.text.includes('physics.v1.md'), false)
  // 学科未定 → 通用兜底。
  const fallback = buildSkillIndex({ enabled: true, skillsDir: SKILLS_DIR })
  assert.equal(fallback.subject, 'general')
  assert.ok(fallback.text.includes('general.v1.md'))
})

test('the index contains no body text from any skill file (16-char windows)', () => {
  // 「正文」= 去掉 `## 什么时候用` 这一节之后的内容。目录**本来就该**带这一节的首句
  // （那是它唯一的出处），所以比对把它排除；除此之外一个字都不许从正文抄过来。
  const bodyWithoutIndexSource = (text) => {
    const lines = text.split('\n')
    const start = lines.findIndex((line) => /^##\s*什么时候用/.test(line.trim()))
    if (start < 0) return text
    let end = lines.length
    for (let index = start + 1; index < lines.length; index += 1) {
      if (/^##\s/.test(lines[index].trim())) { end = index; break }
    }
    return [...lines.slice(0, start), ...lines.slice(end)].join('\n')
  }
  const index = buildSkillIndex({ enabled: true, subject: 'physics', skillsDir: SKILLS_DIR })
  for (const entry of [...SKILL_SKELETONS, ...SKILL_SUBJECTS]) {
    const body = bodyWithoutIndexSource(fs.readFileSync(path.join(SKILLS_DIR, entry.file), 'utf8'))
    const hits = sharedWindows(index.text, body)
    assert.deepEqual(hits, [], `目录里出现了 ${entry.file} 的正文片段：${hits.slice(0, 2).join(' / ')}`)
  }
  // 全文仍然取得到（这才是真「按需取」）。
  const full = readSkillPart({ part: 'explain', skillsDir: SKILLS_DIR })
  assert.equal(full.ok, true)
  assert.equal(full.chars, fs.readFileSync(path.join(SKILLS_DIR, 'explain.v1.md'), 'utf8').trim().length)
  assert.ok(full.chars > index.chars, `单篇全文 ${full.chars} 字应大于目录 ${index.chars} 字`)
})

test('the index is generated from the files: editing 什么时候用 changes the index', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-index-'))
  try {
    for (const entry of fs.readdirSync(SKILLS_DIR)) {
      if (entry.endsWith('.md')) fs.copyFileSync(path.join(SKILLS_DIR, entry), path.join(dir, entry))
    }
    const before = buildSkillIndex({ enabled: true, subject: 'general', skillsDir: dir })
    // 改讲解篇「什么时候用」的第一句 —— 目录必须跟着变，说明它不是手写第二份。
    const explain = path.join(dir, 'explain.v1.md')
    const text = fs.readFileSync(explain, 'utf8').replace(
      /## 什么时候用\n+/,
      '## 什么时候用\n\n用户指着一段古文问「这句什么意思」时，用这一篇。\n\n',
    )
    fs.writeFileSync(explain, text)
    const after = buildSkillIndex({ enabled: true, subject: 'general', skillsDir: dir })
    assert.notEqual(after.text, before.text)
    assert.ok(after.text.includes('古文'), '目录里要出现新的第一句')
    assert.equal(extractWhenToUse(text).startsWith('用户指着一段古文'), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('over the index cap it says so instead of silently trimming', () => {
  const index = buildSkillIndex({ enabled: true, subject: 'physics', skillsDir: SKILLS_DIR })
  const capped = buildSkillIndex({ enabled: true, subject: 'physics', skillsDir: SKILLS_DIR, maxChars: 300 })
  assert.equal(capped.truncated, true)
  assert.ok(capped.chars <= 300, `压到 ${capped.chars} 字`)
  assert.match(capped.text, /目录已压缩/)
  // 默认上限装得下当前目录。
  assert.ok(index.chars <= SKILL_INDEX_MAX_CHARS, `${index.chars} ≤ ${SKILL_INDEX_MAX_CHARS}`)
})

test('the route reads and writes one session without touching the others', async () => {
  await withTempDir(async ({ file }) => {
    const store = createStudyModeStore({ file, now: () => 'T' })
    const handler = createStudyModeHandler({ store, skillsDir: SKILLS_DIR })

    const initial = await callRoute(handler, 'GET', `${STUDY_MODE_PATH}?session=s1`)
    assert.equal(initial.status, 200)
    assert.deepEqual(initial.json.mode, { enabled: false, subject: DEFAULT_SUBJECT })
    assert.equal(initial.json.injection.chars, 0, '默认关闭 → 注入为空')
    assert.deepEqual(initial.json.subjects.map((subject) => subject.label), ['物理', '数学', '通用'])

    const opened = await callRoute(handler, 'PUT', STUDY_MODE_PATH, { sessionId: 's1', enabled: true, subject: 'math' })
    assert.equal(opened.status, 200)
    assert.deepEqual(opened.json.mode, { enabled: true, subject: 'math' })
    // t76：注入的是目录（≤800 字），不是全文。
    assert.ok(opened.json.injection.chars <= SKILL_INDEX_MAX_CHARS)
    assert.ok(opened.json.injection.chars > 200, '目录总得有点内容')
    assert.equal(opened.json.injection.truncated, false)
    assert.match(opened.json.injection.preview, /讲解/)

    // 另一个会话不受影响。
    const other = await callRoute(handler, 'GET', `${STUDY_MODE_PATH}?session=s2`)
    assert.deepEqual(other.json.mode, { enabled: false, subject: DEFAULT_SUBJECT })

    // 关掉 → 回到空。
    const closed = await callRoute(handler, 'PUT', STUDY_MODE_PATH, { sessionId: 's1', enabled: false })
    assert.equal(closed.json.injection.chars, 0)
    assert.equal(closed.json.mode.enabled, false)

    // 参数错误说清楚。
    assert.equal((await callRoute(handler, 'GET', STUDY_MODE_PATH)).status, 400)
    const badSubject = await callRoute(handler, 'PUT', STUDY_MODE_PATH, { sessionId: 's1', subject: '生物' })
    assert.equal(badSubject.status, 400)
    assert.match(badSubject.json.error, /subject 只能是/)
  })
})

test('the tool hands the model exactly what the switch says (empty when off)', async () => {
  await withTempDir(async ({ file }) => {
    const store = createStudyModeStore({ file, now: () => 'T' })
    const definitions = createToolDefinitions({
      db: null,
      paths: {},
      selections: {},
      studyMode: { store, skillsDir: SKILLS_DIR },
    })
    const tool = definitions.find((definition) => definition.name === 'study_skill_text')
    assert.ok(tool, 'study_skill_text 必须注册')

    const off = await tool.execute({ sessionId: 's1' })
    assert.equal(off.enabled, false)
    assert.equal(off.text, '')

    store.set('s1', { enabled: true, subject: 'physics' })
    const on = await tool.execute({ sessionId: 's1' })
    assert.equal(on.enabled, true)
    assert.equal(on.subject, 'physics')
    assert.equal(on.part, '')
    // 不指定 part → 只回目录（≤800 字），并列出可取篇名。
    assert.ok(on.chars <= SKILL_INDEX_MAX_CHARS, `目录 ${on.chars} 字`)
    assert.deepEqual(on.availableParts, ['explain', 'quiz', 'split', 'graph', 'innovation', 'sprint', 'subject'])
    assert.match(on.text, /取全文/)

    // 指定 part → 那一篇的全文（远大于目录）。
    const quiz = await tool.execute({ sessionId: 's1', part: 'quiz' })
    assert.equal(quiz.part, 'quiz')
    assert.ok(quiz.chars > on.chars * 2, `单篇全文 ${quiz.chars} 字应远大于目录 ${on.chars}`)
    assert.match(quiz.text, /^# 出题 skill/)

    // 学科补充也能单独取。
    const subjectText = await tool.execute({ sessionId: 's1', part: 'subject' })
    assert.match(subjectText.text, /^# 物理/)

    // 不存在的篇名要说清可取哪些。
    const unknown = await tool.execute({ sessionId: 's1', part: 'nope' })
    assert.equal(unknown.chars, 0)
    assert.match(unknown.note, /没有这一篇/)
    assert.match(unknown.note, /explain/)

    // 截断时给的是 -1 表示"没截断"（Host 的 schema 子集不接受 null 联合类型）。
    assert.equal(on.truncated, false)
    assert.equal(on.cutAt, -1)
    assert.equal(on.cutLine, -1)

    // 另一个会话仍然空（开关只作用于当前会话）。
    const other = await tool.execute({ sessionId: 's2' })
    assert.equal(other.text, '')
  })
})

test('without a wired store the tool still exists and stays off', async () => {
  const definitions = createToolDefinitions({ db: null, paths: {}, selections: {} })
  const tool = definitions.find((definition) => definition.name === 'study_skill_text')
  const value = await tool.execute({ sessionId: 'anything' })
  assert.equal(value.enabled, false)
  assert.equal(value.text, '')
  assert.match(value.note, /没开学习模式/)
})

test('injectionForSession is the one place that joins state and text', () => {
  withTempDir(({ file }) => {
    const store = createStudyModeStore({ file, now: () => 'T' })
    const off = injectionForSession({ store, skillsDir: SKILLS_DIR, sessionId: 's9' })
    assert.equal(off.injection.text, '')
    store.set('s9', { enabled: true, subject: 'general' })
    const on = injectionForSession({ store, skillsDir: SKILLS_DIR, sessionId: 's9' })
    assert.equal(on.mode.enabled, true)
    assert.ok(on.injection.text.includes('general.v1.md'))
  })
})

test('exam-focused explanation is selectable and uses the current explanation preferences', async () => {
  const store = createMemoryStudyModeStore()
  store.set('course', { enabled: true })
  const calls = []
  const tools = createToolDefinitions({
    db: null, paths: {}, selections: {}, studyMode: { store, skillsDir: SKILLS_DIR },
    explanationFeedback: { rules(skill) { calls.push(skill); return [{ id: 7, rule: 'fixture preference' }] } },
  })
  const tool = tools.find(item => item.name === 'study_skill_text')
  assert.ok(tool.parameters.properties.part.enum.includes('sprint'))
  const result = await tool.execute({ part: 'sprint' }, { agent: { session: { header: { id: 'course' } } } })
  assert.equal(result.truncated, false)
  assert.deepEqual(calls, ['explain'])
  assert.ok(result.text.startsWith(fs.readFileSync(path.join(SKILLS_DIR, 'sprint.v1.md'), 'utf8').trim()))
  assert.ok(result.text.includes('#7 fixture preference'))
})

test('switching active skill groups replaces the sprint subject layer without changing the common file', async () => {
  const store = createMemoryStudyModeStore()
  const read = createToolDefinitions({ db: null, paths: {}, selections: {}, studyMode: { store, skillsDir: SKILLS_DIR },
    explanationFeedback: { rules: (_skill, group) => [{ id: 42, rule: 'active-marker-' + group }] },
  }).find(tool => tool.name === 'study_skill_text')
  const physics = fs.readFileSync(path.join(SKILLS_DIR, 'physics.v1.md'), 'utf8').trim()
  const math = fs.readFileSync(path.join(SKILLS_DIR, 'math.v1.md'), 'utf8').trim()
  for (const group of ['physics','math','physics']) {
    store.set('a', { enabled:true, subject:group })
    for (const part of ['sprint', 'quiz', 'explain', 'split']) {
    const value = await read.execute({part}, {agent:{session:{header:{id:'a'}}}})
    assert.equal(value.subject, group)
    assert.ok(value.text.includes(group==='physics' ? physics : math))
    assert.ok(!value.text.includes(group==='physics' ? math : physics))
    assert.ok(value.text.includes('active-marker-'+group))
    }
  }
})
