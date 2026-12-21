/**
 * 学习模式：**按会话**开关 + 按学科注入 skill 文本（t63）。
 *
 * 用户 2026-11-08：学习模式要在阅读中即时开关，而且**不能污染普通编程会话**。
 *
 * ## 为什么不用宿主 preset
 *
 * 宿主的 `agentPresets` 只能在建会话时选，中途换要重开会话——那就不是「即时开关」了。
 * 所以这里用插件自己的会话级状态：一个 JSON 文件（`<数据目录>/study-mode.json`），
 * 键是会话 id。**不新建宿主 preset、不改宿主配置、不新增会话概念。**
 *
 * ## 宿主指引与按需取篇
 *
 * 开启学习模式的会话会收到讲解、出题、拆分的短指引（见宿主入口）。
 * study_skill_text 不带篇名时返回目录；指定篇名时返回相应正文和个人规则。
 * 目录的「什么时候用」来自各篇文件。路由和工具共用这里的拼装逻辑。
 *
 * ## 长度上限
 *
 * 四篇骨架 + 一份学科口径一起读很长。上限存在（`SKILL_MAX_CHARS`），超了**不静默截断**：
 * 返回实际字数、截断位置（第几个字、第几行）与一段说明，界面照原话显示。
 *
 * @module study-notes/study-mode
 */
import fs from 'node:fs'
import path from 'node:path'

/** 骨架（顺序就是注入顺序：讲解 → 出题 → 拆分 → 图谱 → 创新题 → 按题压缩讲解）。 */
export const SKILL_SKELETONS = Object.freeze([
  { id: 'explain', label: '讲解', file: 'explain.v1.md' },
  { id: 'quiz', label: '出题', file: 'quiz.v4.md' },
  { id: 'split', label: '拆分', file: 'split.v2.md' },
  { id: 'graph', label: '图谱', file: 'graph.v1.md' },
  { id: 'innovation', label: '创新题', file: 'innovation.v1.md' },
  { id: 'sprint', label: '按题精讲', file: 'sprint.v1.md' },
])

/** Personal rules are loaded only with one of the three day-to-day skills. */
export const PREFERENCE_SKILLS = Object.freeze(['explain', 'quiz', 'split'])

/** Render the same text for the budget check and for skill retrieval. */
export function formatSkillPreferences(entries) {
  if (entries.length === 0) return ''
  return '\n\n## 用户已确认的长期规则\n同一事项按这里的现用规则处理。\n' + entries.map(({ id, rule }) => `- #${id} ${rule}`).join('\n')
}

/** 三份学科口径（叠加在骨架上）。 */
export const SKILL_SUBJECTS = Object.freeze([
  { id: 'physics', label: '物理', file: 'physics.v1.md' },
  { id: 'math', label: '数学', file: 'math.v1.md' },
  { id: 'general', label: '通用', file: 'general.v1.md' },
])

/** 学科没选（或存的是老值）时用通用兜底。 */
export const DEFAULT_SUBJECT = 'general'

/**
 * 学习模式**注入上限**：一份目录最多 800 字（t76）。
 *
 * 超过就说明目录写得啰嗦，不是内容长——每篇只有一行「什么时候用 + 怎么取全文」。
 */
export const SKILL_INDEX_MAX_CHARS = 800

/**
 * 取**单篇全文**时的上限（防一篇被写成几万字把上下文塞满）；超了要报实际字数与截断位置。
 *
 * 定 16000 而不是 12000：当前「四篇骨架 + 一份学科口径」实测 13.6k 字，卡在
 * 12000 会让**每一次**打开学习模式都截断——上限是防呆护栏，不是日常裁剪。
 * 文件以后长大（新版本、更多学科）才会真正触发截断，那时报字数与行号。
 */
export const SKILL_MAX_CHARS = 20000

/** 会话状态文件（放在数据目录里，跟库一起备份）。 */
export const STUDY_MODE_FILE = 'study-mode.json'

/** 一个会话的默认状态：关闭。 */
export const DEFAULT_MODE = Object.freeze({ enabled: false, subject: DEFAULT_SUBJECT })

/**
 * 校验学科 id，未给或非法时回落到通用。
 *
 * @param {unknown} subject
 * @returns {string}
 */
export function normalizeSubject(subject) {
  const value = typeof subject === 'string' ? subject.trim() : ''
  return SKILL_SUBJECTS.some((entry) => entry.id === value) ? value : DEFAULT_SUBJECT
}

/**
 * 把「四篇骨架 + 学科口径」拼成一段注入文本。
 *
 * 关闭时**返回空串**——普通编程会话零影响，这是这个模块最要紧的一条。
 *
 * @param {{
 *   enabled?: boolean,
 *   subject?: string,
 *   skillsDir: string,
 *   readFile?: (file: string) => string,
 *   maxChars?: number,
 * }} input
 * @returns {{
 *   enabled: boolean, subject: string, subjectLabel: string,
 *   text: string, chars: number, maxChars: number,
 *   truncated: boolean, cutAt: number|null, cutLine: number|null,
 *   pieces: { id: string, label: string, file: string, chars: number, kept: boolean }[],
 *   note: string,
 * }}
 */
/**
 * 从一篇 skill 的 `## 什么时候用` 节里抽**第一句**（目录用）。
 *
 * 抽不到就退回「见全文」——目录宁可少一句，也不要编一句。
 *
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {string}
 */
export function extractWhenToUse(text, maxChars = 60) {
  const lines = String(text ?? '').split('\n')
  const start = lines.findIndex((line) => /^##\s*什么时候用/.test(line.trim()))
  let paragraph = ''
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    const trimmed = line.trim()
    if (trimmed === '') {
      if (paragraph !== '') break
      continue
    }
    if (/^#{1,6}\s/.test(trimmed)) break
    // 跳过 "**用**：" 这类小标题行，取真正描述场景的第一句。
    if (/^\*\*[^*]+\*\*\s*[:：]?$/.test(trimmed)) continue
    paragraph = trimmed
    break
  }
  if (paragraph === '') {
    // 学科文件没有「什么时候用」这一节：退一步取开头的引言块（`> 这一篇管…`）。
    const intro = lines.find((line) => line.trim().startsWith('>'))
    paragraph = intro === undefined ? '' : intro.trim().replace(/^>\s*/, '')
  }
  if (paragraph === '') return ''
  const sentence = paragraph.split('。')[0].replace(/^[-*]\s*/, '').trim()
  if (sentence === '') return ''
  return sentence.length > maxChars ? `${sentence.slice(0, maxChars - 1)}…` : sentence
}

/**
 * 文件名里的版本号（`explain.v1.md` → `v1`）。
 *
 * @param {string} file
 * @returns {string}
 */
export function versionOf(file) {
  const match = /\.(v\d+)\.md$/i.exec(String(file ?? ''))
  return match === null ? '' : match[1]
}

/** 目录里「什么时候用」与「怎么取全文」之间的分隔符，压缩超长目录时用。 */
const TAKE_LABEL_PATTERN = /：(.{0,28}?)(…)?｜取全文/

/** 三条跨篇硬红线：目录里固定写这三句（不是正文搬运，是判决口径的索引）。 */
export const CROSS_CUTTING_RED_LINES = Object.freeze([
  '学习习惯按篇用 study_explanation_feedback 查看、保存或原位修改；本次要求只用于当次。',
  '图谱的边只表示"有关系"，内容永远在 note 正文里',
  '判分 ≠ 评分：评分只认用户显式确认，对话里的描述不算',
])

/**
 * 一次读取所有 skill 文件（原文 + 抽取的「什么时候用」+ 版本）。
 *
 * @param {{ skillsDir: string, readFile?: (file: string) => string }} input
 * @returns {{ id: string, label: string, file: string, version: string, whenToUse: string, text: string, kind: 'skeleton'|'subject' }[]}
 */
export function loadSkillParts(input) {
  const readFile = input.readFile ?? ((file) => fs.readFileSync(file, 'utf8'))
  const wanted = [
    ...SKILL_SKELETONS.map((piece) => ({ ...piece, kind: 'skeleton' })),
    ...SKILL_SUBJECTS.map((piece) => ({ ...piece, id: `subject:${piece.id}`, label: `学科补充（${piece.label}）`, kind: 'subject' })),
  ]
  return wanted.map((piece) => {
    let text = ''
    try {
      text = String(readFile(path.join(input.skillsDir, piece.file)) ?? '')
    } catch {
      text = ''
    }
    return {
      id: piece.id,
      label: piece.label,
      file: piece.file,
      version: versionOf(piece.file),
      // 学科文件没有「什么时候用」这一节，它的开头是「这一份只写…」的引言——
      // 那是正文，抄进目录就是正文片段。所以学科行只给名字 + 怎么取，不引原文。
      whenToUse: piece.kind === 'subject' ? '' : extractWhenToUse(text),
      text,
      kind: piece.kind,
    }
  })
}

/**
 * 生成学习模式的**目录**（≤800 字）：每篇一行 + 三条跨篇硬红线。
 *
 * 关闭时返回空串——普通编程会话零影响。
 *
 * @param {{
 *   enabled?: boolean,
 *   subject?: string,
 *   skillsDir: string,
 *   readFile?: (file: string) => string,
 *   maxChars?: number,
 * }} input
 * @returns {{
 *   kind: 'index', enabled: boolean, subject: string, subjectLabel: string,
 *   text: string, chars: number, maxChars: number, truncated: boolean,
 *   parts: { id: string, label: string, file: string, version: string, whenToUse: string, chars: number, takes: string }[],
 *   redLines: string[], note: string,
 * }}
 */
export function buildSkillIndex(input) {
  const enabled = input.enabled === true
  const subject = normalizeSubject(input.subject)
  const maxChars = Number.isFinite(input.maxChars) ? Math.max(0, Math.trunc(input.maxChars)) : SKILL_INDEX_MAX_CHARS
  const subjectEntry = SKILL_SUBJECTS.find((entry) => entry.id === subject) ?? SKILL_SUBJECTS.at(-1)
  const all = loadSkillParts({ skillsDir: input.skillsDir, readFile: input.readFile })

  if (!enabled) {
    return {
      kind: 'index',
      enabled: false,
      subject,
      subjectLabel: subjectEntry.label,
      text: '',
      chars: 0,
      maxChars,
      truncated: false,
      parts: [],
      redLines: [],
      note: '学习模式关闭：不注入任何 skill（普通对话零影响）。',
    }
  }

  const skeletons = all.filter((part) => part.kind === 'skeleton')
  const subjectPart = all.find((part) => part.id === `subject:${subject}`) ?? all.find((part) => part.kind === 'subject')
  const picked = [...skeletons, subjectPart].filter(Boolean)
  const lines = ['学习模式：技能目录。取全文用 study_skill_text，part 参数见各行。']
  for (const part of picked) {
    const takes = part.kind === 'subject' ? 'subject' : part.id
    const head = `- ${part.label} ${part.file}`
    lines.push(part.whenToUse === ''
      ? `${head}｜取全文 part:"${takes}"`
      : `${head}：${part.whenToUse}｜取全文 part:"${takes}"`)
  }
  lines.push(`跨篇硬红线：${CROSS_CUTTING_RED_LINES.map((line, index) => `${index + 1}) ${line}`).join('；')}`)
  lines.push(`当前学科：${subjectEntry.label}（学科补充取 ${subjectPart?.file ?? '—'}，用 study_skill_text({part:"subject"})；改学科在阅读器顶部开关）`)

  let text = lines.join('\n')
  let truncated = false
  if (text.length > maxChars) {
    // 目录超长只可能是行太长：把每行的「什么时候用」再砍短，并如实标注。
    truncated = true
    const tightened = lines.map((line) => line.replace(TAKE_LABEL_PATTERN, '：$1…｜取全文'))
    text = tightened.join('\n')
    if (text.length > maxChars) text = `${text.slice(0, maxChars - 12).trimEnd()}\n（目录已压缩）`
  }

  return {
    kind: 'index',
    enabled: true,
    subject,
    subjectLabel: subjectEntry.label,
    text,
    chars: text.length,
    maxChars,
    truncated,
    parts: picked.map((part) => ({
      id: part.id,
      label: part.label,
      file: part.file,
      version: part.version,
      whenToUse: part.whenToUse,
      chars: part.text.length,
      takes: part.kind === 'subject' ? 'subject' : part.id,
    })),
    redLines: [...CROSS_CUTTING_RED_LINES],
    note: `学习模式开启（${subjectEntry.label}）：注入技能目录 ${text.length} 字（上限 ${maxChars}），全文按篇名取。`,
  }
}

/**
 * 老名字：仍然返回**目录**（t76 起不再返回全文）。
 *
 * @param {Parameters<typeof buildSkillIndex>[0]} input
 * @returns {ReturnType<typeof buildSkillIndex>}
 */
export function buildSkillInjection(input) {
  return buildSkillIndex(input)
}

/**
 * 取**单篇全文**：`explain` / `quiz` / `split` / `graph` / `subject`（当前学科）。
 *
 * @param {{
 *   part: string,
 *   subject?: string,
 *   skillsDir: string,
 *   readFile?: (file: string) => string,
 *   maxChars?: number,
 *   preferences?: { rule: string }[],
 *   includeGroup?: boolean,
 * }} input
 * @returns {{ ok: boolean, part: string, label: string, file: string, version: string, text: string, chars: number, truncated: boolean, note: string, readReceipt?: string }}
 */
export function readSkillPart(input) {
  const maxChars = Number.isFinite(input.maxChars) ? Math.max(0, Math.trunc(input.maxChars)) : SKILL_MAX_CHARS
  const wanted = String(input.part ?? '').trim()
  const all = loadSkillParts({ skillsDir: input.skillsDir, readFile: input.readFile })
  const subject = normalizeSubject(input.subject)
  const found = wanted === 'subject'
    ? all.find((part) => part.id === `subject:${subject}`) ?? all.find((part) => part.kind === 'subject')
    : all.find((part) => part.id === wanted)
  if (found === undefined) {
    return {
      ok: false,
      part: wanted,
      label: '',
      file: '',
      version: '',
      text: '',
      chars: 0,
      truncated: false,
      note: `没有这一篇：${wanted === '' ? '（未指定）' : wanted}。可取：${all.map((part) => (part.kind === 'subject' ? 'subject' : part.id)).join(' / ')}`,
    }
  }
  const groupText = input.includeGroup ? all.find(part => part.id === 'subject:' + subject)?.text.trim() : ''
  const groupSection = groupText ? '\n\n## 当前技能组（采用与本次任务相关的约定）\n' + groupText : ''
  const core = found.text.trim()
  const personal = formatSkillPreferences(input.preferences ?? [])
  const separateGroup = core.length + personal.length + groupSection.length > maxChars && Boolean(groupSection)
  const full = core + (separateGroup ? '' : groupSection) + personal
  // Describe only what this call delivers. An empty/missing core can still
  // produce text from preferences or the group supplement.
  const includesSubject = found.kind === 'subject' || Boolean(groupSection && !separateGroup)
  const group = SKILL_SUBJECTS.find(entry => entry.id === subject).label + '组'
  const label = found.kind === 'subject' ? '学科补充' : found.label
  const coverage = includesSubject ? group : group + '（未附学科补充）'
  const readReceipt = core ? (full.length > maxChars ? '部分读取：' : '已读取：') + label + ' · ' + coverage : ''
  const groupHint = separateGroup ? ' 当前组口径请另取 study_skill_text({part:"subject"})。' : ''
  if (full.length <= maxChars) {
    return {
      ok: true, readReceipt,
      part: wanted,
      label: found.label,
      file: found.file,
      version: found.version,
      text: full,
      chars: full.length,
      truncated: false,
      note: `${found.label} 全文 ${full.length} 字。` + groupHint,
    }
  }
  const slice = full.slice(0, maxChars)
  const cutAt = slice.lastIndexOf('\n') > 0 ? slice.lastIndexOf('\n') : maxChars
  return {
    ok: true, readReceipt,
    part: wanted,
    label: found.label,
    file: found.file,
    version: found.version,
    text: full.slice(0, cutAt),
    chars: full.length,
    truncated: true,
    note: `${found.label} 全文 ${full.length} 字，超过单篇上限 ${maxChars} 字，已在第 ${cutAt} 字截断（未给全部）。` + groupHint,
  }
}

/**
 * 按会话存的状态（JSON 文件，跟数据目录一起备份）。
 *
 * 不同会话互不影响；重开插件后状态还在（这就是"重开后保留"）。
 *
 * @param {{
 *   file: string,
 *   fsImpl?: typeof fs,
 *   now?: () => string,
 * }} options
 * @returns {{
 *   get: (sessionId: string) => { enabled: boolean, subject: string },
 *   set: (sessionId: string, patch: { enabled?: boolean, subject?: string }) => { enabled: boolean, subject: string },
 *   clear: (sessionId: string) => void,
 *   sessions: () => string[],
 *   file: string,
 * }}
 */
export function createStudyModeStore(options) {
  const file = options.file
  const fsImpl = options.fsImpl ?? fs
  const now = options.now ?? (() => new Date().toISOString())
  /** @type {{ version: number, sessions: Record<string, any> }} */
  const listeners = new Set()
  let data = readState()

  function readState() {
    try {
      const parsed = JSON.parse(fsImpl.readFileSync(file, 'utf8'))
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.sessions === 'object') {
        return { version: 1, sessions: parsed.sessions }
      }
    } catch {
      // 文件不存在或坏了：从空状态开始，不因为一个坏文件让插件起不来。
    }
    return { version: 1, sessions: {} }
  }

  function persist() {
    try {
      fsImpl.mkdirSync(path.dirname(file), { recursive: true })
      fsImpl.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
    } catch {
      // 写不进去不影响内存里的开关；下次再试。
    }
  }

  const sanitize = (entry) => ({
    enabled: entry?.enabled === true,
    subject: normalizeSubject(entry?.subject),
  })

  return {
    file,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    get(sessionId) {
      const key = String(sessionId ?? '')
      if (key === '') return { ...DEFAULT_MODE }
      return sanitize(data.sessions[key])
    },
    set(sessionId, patch) {
      const key = String(sessionId ?? '')
      if (key === '') throw new Error('需要一个会话 id：学习模式是按会话存的')
      const current = sanitize(data.sessions[key])
      const next = sanitize({
        enabled: patch?.enabled === undefined ? current.enabled : patch.enabled === true,
        subject: patch?.subject === undefined ? current.subject : patch.subject,
      })
      data.sessions[key] = { ...next, updatedAt: now() }
      if (current.subject !== next.subject || current.enabled !== next.enabled) for (const fn of listeners) fn(key)
      persist()
      return next
    },
    clear(sessionId) {
      const key = String(sessionId ?? '')
      if (key === '') return
      delete data.sessions[key]
      for (const fn of listeners) fn(key)
      persist()
    },
    sessions: () => Object.keys(data.sessions).sort(),
  }
}

/**
 * 没有数据目录时用的内存版（进程内有效，测试与只读调用）。
 *
 * @returns {{ get: Function, set: Function, clear: Function, sessions: Function, file: null }}
 */
export function createMemoryStudyModeStore() {
  const sessions = new Map()
  const sanitize = (entry) => ({
    enabled: entry?.enabled === true,
    subject: normalizeSubject(entry?.subject),
  })
  return {
    file: null,
    get(sessionId) {
      const key = String(sessionId ?? '')
      return key === '' ? { ...DEFAULT_MODE } : sanitize(sessions.get(key))
    },
    set(sessionId, patch) {
      const key = String(sessionId ?? '')
      if (key === '') throw new Error('需要一个会话 id：学习模式是按会话存的')
      const current = sanitize(sessions.get(key))
      const next = sanitize({
        enabled: patch?.enabled === undefined ? current.enabled : patch.enabled === true,
        subject: patch?.subject === undefined ? current.subject : patch.subject,
      })
      sessions.set(key, next)
      return next
    },
    clear(sessionId) {
      sessions.delete(String(sessionId ?? ''))
    },
    sessions: () => [...sessions.keys()].sort(),
  }
}

/**
 * 一次拿全：状态 + 该会话该注入什么（关闭时 text 为空）。
 *
 * @param {{
 *   store: ReturnType<typeof createStudyModeStore>,
 *   skillsDir: string,
 *   sessionId: string,
 *   readFile?: (file: string) => string,
 *   maxChars?: number,
 * }} input
 * @returns {{ mode: { enabled: boolean, subject: string }, injection: ReturnType<typeof buildSkillInjection> }}
 */
export function injectionForSession(input) {
  const mode = input.store.get(input.sessionId)
  const injection = buildSkillInjection({
    enabled: mode.enabled,
    subject: mode.subject,
    skillsDir: input.skillsDir,
    readFile: input.readFile,
    maxChars: input.maxChars,
  })
  return { mode, injection }
}
