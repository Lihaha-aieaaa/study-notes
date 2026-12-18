/**
 * 只读导出：把 note 写成一堆 `.md` 文件，丢进 Obsidian 里看（t56）。
 *
 * 用户 2026-11-08 的原话：**只是在 Obsidian 里看而已**，顺便用它现成的跳转。
 * 所以这个模块的设计目标是「导出之后不再回来」：
 *
 * - **一个 note 一个文件**，文件名就是标题（重名加短 id 后缀）—— Obsidian 的
 *   `[[标题]]` 靠文件名解析，标题即文件名是唯一能让它点得动的方式。
 * - **note↔note 的 `[[…]]` 原样保留**：目标和文件都在，点得动。
 * - **页链接原样保留**（用户 2026-11-08 最终口径：「页不是 .md 文件本来跳不过去」）：
 *   `[[P.42]]` 就留在正文里，**不造占位文件、不降级成纯文字**。Obsidian 会把它显示成
 *   「未创建的链接」——看得见、跳不过去，这符合预期。插件内（阅读器）页链接照旧能跳，
 *   那是 t55 的事，这里不动。
 * - **不做同步**：不监听文件、不回写库、不合并 Obsidian 里的改动。导出是单向快照，
 *   幂等（同一内容两次导出除 `exported_at` 外逐字节一致）。
 *
 * @module study-notes/export-md
 */
import fs from 'node:fs'
import path from 'node:path'

import { exportDirName } from './gc.js'
import { projectNote } from './notes.js'
import { listQuestions } from './questions.js'

/** 一条 note 一行的 `.md` 结构版本；变了就说明导出格式换了。 */
export const EXPORT_FORMAT_VERSION = 1

/** 题目文件放在导出目录的这个子文件夹里（Obsidian 的 `[[id]]` 按文件名解析，不受目录影响）。 */
export const QUESTION_DIR = '题目'

/** Windows/macOS 都不接受的文件名字符，统一换成 `_`。 */
const ILLEGAL_FILENAME = /[\\/:*?"<>|\u0000-\u001f]/g

/** `[[…]]`，和 graph-edges 的链接语法同源。 */
const LINK_PATTERN = /\[\[([^\]]+)\]\]/g

/**
 * 一个 note 的导出文件名（不含 `.md`）。
 *
 * 标题可能重复、可能带斜杠、可能为空——这三种都得给一个稳定名字，
 * 否则 Obsidian 里的 `[[标题]]` 会指向一个不存在的文件。
 *
 * @param {{ id: string, title: string }} note
 * @returns {string}
 */
export function exportBasename(note) {
  const cleaned = String(note.title ?? '')
    .replace(ILLEGAL_FILENAME, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return cleaned === '' ? `note-${note.id}` : cleaned
}

/**
 * 给所有 note 定稿文件名：重名的加短 id 后缀（同一份数据每次都必须得到同一个名字）。
 *
 * @param {{ id: string, title: string }[]} notes
 * @returns {Map<string, string>} note id → basename
 */
export function assignBasenames(notes) {
  const byBase = new Map()
  for (const note of notes) {
    const base = exportBasename(note)
    if (!byBase.has(base)) byBase.set(base, [])
    byBase.get(base).push(note.id)
  }
  const assigned = new Map()
  for (const [base, ids] of byBase) {
    const sorted = ids.slice().sort()
    if (sorted.length === 1) {
      assigned.set(sorted[0], base)
      continue
    }
    for (const id of sorted) assigned.set(id, `${base} (${String(id).slice(0, 8)})`)
  }
  return assigned
}

/**
 * YAML frontmatter. 值一律双引号转义，标题里带引号/冒号也不会写坏。
 *
 * @param {{ note: any, materialTitle: string|null }} input
 * @param {string} exportedAt
 * @returns {string}
 */
export function frontmatter(input, exportedAt) {
  const { note, materialTitle } = input
  const tags = Array.isArray(note.tags) ? note.tags : []
  const lines = [
    '---',
    `id: ${JSON.stringify(String(note.id))}`,
    `title: ${JSON.stringify(String(note.title ?? ''))}`,
    `tags: [${tags.map((tag) => JSON.stringify(String(tag))).join(', ')}]`,
    `source_material: ${JSON.stringify(materialTitle ?? '')}`,
    `source_material_id: ${JSON.stringify(String(note.source?.materialId ?? ''))}`,
    `source_page: ${note.source?.page ?? 'null'}`,
    `source_page_end: ${note.source?.pageEnd ?? 'null'}`,
    `source_para_start: ${note.source?.paraStart ?? 'null'}`,
    `source_para_end: ${note.source?.paraEnd ?? 'null'}`,
    `created_at: ${JSON.stringify(String(note.createdAt ?? ''))}`,
    `rev: ${Number(note.rev ?? 1)}`,
    `export_format: ${EXPORT_FORMAT_VERSION}`,
    `exported_at: ${JSON.stringify(exportedAt)}`,
    '---',
  ]
  return lines.join('\n')
}

/**
 * 正文改写：note 链接留着（能点），页链接原样保留（Obsidian 里是虚链接，符合预期）。
 *
 * @param {string} body
 * @param {{ linkTargets: Map<string, string> }} context  note 标题 → 导出后的 basename
 * @returns {{ text: string, clickable: number, pageLinks: number, pending: number, pages: { page: number, paraStart: number|null }[] }}
 */
export function rewriteBody(body, context) {
  let clickable = 0
  let pageLinks = 0
  let pending = 0
  const pages = []
  const text = String(body ?? '').replace(LINK_PATTERN, (raw, inner) => {
    const label = String(inner).trim()
    const page = label.match(/^(?:.+?:\s*)?P\.?\s*(\d{1,5})(?:\s*#\s*(\d{1,4})(?:-(\d{1,4}))?)?$/i)
    if (page !== null) {
      // 页不是 .md，Obsidian 里跳不过去——但**保留原写法**，不造假目标也不改文字。
      pageLinks += 1
      pages.push({ page: Number(page[1]), paraStart: page[2] === undefined ? null : Number(page[2]) })
      return raw
    }
    const bare = label.replace(/^note\s*:\s*/i, '')
    const target = context.linkTargets.get(bare)
    if (target !== undefined) {
      clickable += 1
      // 目标文件名和标题一样时保持原写法；重名加过后缀时要改成真实文件名，否则点不动。
      return target === bare ? raw : `[[${target}]]`
    }
    // 还没创建的 note：原样保留（虚链接），Obsidian 里会显示成未解析链接。
    pending += 1
    return raw
  })
  return { text, clickable, pageLinks, pending, pages }
}

/**
 * 一整个 `.md` 文件的内容。
 *
 * @param {{
 *   note: any, materialTitle: string|null, materialById?: Map<string, object>, linkTargets: Map<string, string>, exportedAt: string,
 *   relatedQuestions?: { id: string, title: string }[],
 *   questionBasename?: (id: string) => string,
 * }} input
 * @returns {{ content: string, clickable: number, pageLinks: number, pending: number, pages: object[] }}
 */
export function renderMarkdown(input) {
  const sources = input.note.sources?.length > 1 || input.note.parts?.length ? input.note.sources ?? [] : []
  const links = sources.filter((source) => source.materialId && source.page).map((source) => {
    const title = input.materialById?.get(source.materialId)?.title || source.materialId
    return `[[${title}:P.${source.page}]]`
  }).filter((link) => !(input.note.body ?? '').includes(link))
  const text = [input.note.body ?? '', ...links].join('\n\n')
  const body = rewriteBody(text, { linkTargets: input.linkTargets })
  const heading = `# ${input.note.title ?? input.note.id}\n`
  // t57：相关题目清单是**算出来的**，所以正文里永远不会出现「相关三题」而库里五题。
  const questions = Array.isArray(input.relatedQuestions) ? input.relatedQuestions : []
  const questionSection = questions.length === 0
    ? ''
    : `\n## 相关题目\n\n${questions
      .map((question) => `- [[${input.questionBasename(question.id)}|${question.title}]]`)
      .join('\n')}\n`
  const content = `${frontmatter({ note: input.note, materialTitle: input.materialTitle }, input.exportedAt)}\n\n${heading}\n${body.text}\n${questionSection}`
  return { content, clickable: body.clickable, pageLinks: body.pageLinks, pending: body.pending, pages: body.pages }
}

/**
 * 一道题的 `.md` 文件内容：frontmatter（id / 来源 note / 角度）+ 题干 + 答案 +
 * 回 note 的链接。**没有**任何「做过几次 / 答对几次 / 正确率」——那是排期数据。
 *
 * @param {{ question: any, noteBasename: string, exportedAt: string }} input
 * @returns {string}
 */
export function renderQuestionFile(input) {
  const { question } = input
  return [
    '---',
    `id: ${JSON.stringify(question.id)}`,
    `title: ${JSON.stringify(question.title)}`,
    `angle: ${JSON.stringify(question.angle)}`,
    `angle_label: ${JSON.stringify(question.angleLabel)}`,
    `source_note: ${JSON.stringify(question.sourceNote.id)}`,
    `source_note_title: ${JSON.stringify(question.sourceNote.title)}`,
    `export_format: ${EXPORT_FORMAT_VERSION}`,
    `exported_at: ${JSON.stringify(input.exportedAt)}`,
    '---',
    '',
    `# ${question.title}`,
    '',
    '## 题目',
    '',
    question.prompt,
    '',
    '## 答案',
    '',
    question.answer,
    '',
    '## 来源笔记',
    '',
    `- [[${input.noteBasename}|${question.sourceNote.title}]]`,
    '',
  ].join('\n')
}

/**
 * 导出一个文件夹。**只读库**：不写任何表，不监听文件，不回写。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ outDir: string, now?: string, notes?: any[], materials?: any[] }} options
 * @returns {{
 *   outDir: string,
 *   files: number,
 *   noteFiles: number,
 *   clickableLinks: number,
 *   pageLinks: number,
 *   pendingLinks: number,
 *   written: { id: string, file: string }[],
 *   note: string,
 * }}
 */
export function exportNotes(db, options) {
  const outDir = String(options?.outDir ?? '').trim()
  if (outDir === '') throw new Error('导出需要一个输出目录（outDir）')
  const exportedAt = options.now ?? new Date().toISOString()
  // t59：每次导出落到 export/<时间戳>/，多次导出不再混在同一层。
  const stamped = options.stamped === false ? outDir : path.join(outDir, exportDirName(exportedAt))
  const notes = Array.isArray(options.notes) ? options.notes : readNotes(db)
  const materials = Array.isArray(options.materials) ? options.materials : readMaterials(db)
  const questions = Array.isArray(options.questions) ? options.questions : listQuestions(db)
  const materialById = new Map(materials.map((material) => [material.id, material]))
  const basenames = assignBasenames(notes)
  // 只有**标题唯一**的 note 才能被 `[[标题]]` 指到；重名时保留原写法（Obsidian 里
  // 会显示成未解析链接），不替用户挑一个——挑错比点不动更糟。
  const titleCount = new Map()
  for (const note of notes) {
    const title = String(note.title ?? '')
    titleCount.set(title, (titleCount.get(title) ?? 0) + 1)
  }
  const linkTargets = new Map()
  for (const [id, base] of basenames) {
    const note = notes.find((entry) => entry.id === id)
    if (note === undefined) continue
    const title = String(note.title ?? '')
    if (titleCount.get(title) === 1) linkTargets.set(title, base)
  }

  fs.mkdirSync(stamped, { recursive: true })
  let clickableLinks = 0
  let pageLinks = 0
  let pendingLinks = 0
  const written = []
  for (const note of notes) {
    const materialId = note.source?.materialId ?? null
    const materialTitle = materialId === null ? null : (materialById.get(materialId)?.title ?? null)
    const rendered = renderMarkdown({
      note,
      materialTitle,
      materialById,
      linkTargets,
      exportedAt,
      relatedQuestions: questions.filter((question) => question.noteId === note.id),
      questionBasename: (id) => String(id),
    })
    const file = path.join(stamped, `${basenames.get(note.id)}.md`)
    // 同样的内容不重写文件（幂等：值相同就不动 mtime）。
    const existing = readIfExists(file)
    if (existing !== rendered.content) fs.writeFileSync(file, rendered.content)
    clickableLinks += rendered.clickable
    pageLinks += rendered.pageLinks
    pendingLinks += rendered.pending
    written.push({ id: note.id, file })
  }
  // 题目文件：一题一个，放在 题目/ 下（文件名就是稳定 id）。
  const questionDir = path.join(stamped, QUESTION_DIR)
  fs.mkdirSync(questionDir, { recursive: true })
  const questionWritten = []
  for (const question of questions) {
    const noteBasename = basenames.get(question.noteId) ?? question.sourceNote.title
    const content = renderQuestionFile({ question, noteBasename, exportedAt })
    const file = path.join(questionDir, `${question.id}.md`)
    const existing = readIfExists(file)
    if (existing !== content) fs.writeFileSync(file, content)
    questionWritten.push({ id: question.id, file })
  }

  return {
    outDir: stamped,
    files: written.length + questionWritten.length,
    noteFiles: written.length,
    questionFiles: questionWritten.length,
    clickableLinks,
    pageLinks,
    pendingLinks,
    written: [...written, ...questionWritten].sort((a, b) => a.file.localeCompare(b.file)),
    note: `导出 ${written.length} 个 note 文件 + ${questionWritten.length} 个题目文件到 ${stamped}：可点 note 链接 ${clickableLinks} 条、`
      + `页链接 ${pageLinks} 条（在 Obsidian 中不可跳转）、指向未创建目标 ${pendingLinks} 条（原样保留）。`
      + '只读导出，不做同步。',
  }
}

/** @param {string} file */
function readIfExists(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {any[]}
 */
function readNotes(db) {
  return db
    .prepare('SELECT * FROM notes ORDER BY created_at ASC, id ASC')
    .all()
    .map((row) => projectNote(row, db))
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {any[]}
 */
function readMaterials(db) {
  return db.prepare('SELECT id, title, path FROM materials').all()
}
