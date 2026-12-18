/**
 * 题目作为**可寻址实体**（t57）。
 *
 * 用户 2026-11-08：题目也要做成文件、能和 note 互相跳；但**不要显示「做过几次、
 * 答对几次、正确率」**——那些属于排期（FSRS / review_log），不是展示。
 *
 * ## 为什么不新建表
 *
 * 题目一直存在 `quiz_sets.cards`（一轮题 = 一行 JSON），那份数据已经是**一题一条
 * card**。再开一张 questions 表会变成第二份真源：note 一改，两边就开始不一致。
 * 所以这里给每张 card 算一个**内容稳定的 id**：同一个 note 的同一张 card，无论
 * 重导出多少次、跨多少轮，id 都一样；内容变了 id 就变（这是对的，题目本身变了）。
 *
 * ## 清单是算出来的，不是抄来的
 *
 * note → 题目清单由 `relatedQuestionsFor()` 现算，不写在 note 正文里。正文写
 * 「相关三题」而库里五题的那种不一致，在这个设计下不可能出现：没有第二处可写。
 *
 * @module study-notes/questions
 */
import crypto from 'node:crypto'

/** 出题角度的中文名。角度就是 card 的 `kind`，这里只做展示映射。 */
export const ANGLE_LABELS = Object.freeze({
  recall: '回忆',
  apply: '应用',
  compare: '对比',
  explain: '解释',
})

/** 题目的入口就是既有的 quiz 路由（`?question=<id>`），不新增一条会 404 的假路由。 */
export const QUESTION_PATH = '/study-notes/quiz'

/**
 * 一道题的地址。
 *
 * @param {string} id
 * @returns {string}
 */
export function questionHref(id) {
  return `${QUESTION_PATH}?question=${encodeURIComponent(id)}`
}

/**
 * 题目 id：内容哈希，稳定且可单独引用。
 *
 * 同一个 note 的同一张 card → 永远同一个 id；card 的题干/答案/角度任何一个变了，
 * id 就变——那时它确实已经是另一道题了。
 *
 * @param {{ noteId: string, kind?: string, prompt?: string, answer?: string }} card
 * @returns {string}
 */
export function questionId(card) {
  const digest = crypto
    .createHash('sha256')
    .update([card.noteId, card.kind ?? 'recall', card.prompt ?? '', card.answer ?? ''].join('\u0000'))
    .digest('hex')
  return `q-${digest.slice(0, 12)}`
}

/**
 * 题目标题：用 note 标题 + 角度，**不带任何统计**。
 *
 * @param {{ noteTitle: string, kind?: string }} input
 * @returns {string}
 */
export function questionTitle(input) {
  const angle = ANGLE_LABELS[input.kind ?? 'recall'] ?? (input.kind ?? '回忆')
  return `${input.noteTitle} · ${angle}`
}

/**
 * 把一条 card 变成一个可寻址的题目记录。
 *
 * @param {{ card: any, noteId: string, noteTitle: string }} input
 * @returns {{
 *   id: string, title: string, angle: string, angleLabel: string,
 *   prompt: string, answer: string, href: string,
 *   sourceNote: { id: string, title: string, href: string },
 *   noteId: string, noteTitle: string,
 * }}
 */
export function toQuestion(input) {
  const card = input.card ?? {}
  const id = questionId({ noteId: input.noteId, kind: card.kind, prompt: card.prompt, answer: card.answer })
  const angleLabel = ANGLE_LABELS[card.kind ?? 'recall'] ?? (card.kind ?? '回忆')
  return {
    id,
    title: questionTitle({ noteTitle: input.noteTitle, kind: card.kind }),
    angle: card.kind ?? 'recall',
    angleLabel,
    prompt: String(card.prompt ?? ''),
    answer: String(card.answer ?? ''),
    href: questionHref(id),
    // 题目侧的「回 note」链接——界面直接渲染这一段。
    sourceNote: {
      id: input.noteId,
      title: input.noteTitle,
      href: `/study-notes/note/${input.noteId}`,
    },
    noteId: input.noteId,
    noteTitle: input.noteTitle,
  }
}

/**
 * 所有题目（按 note 分组、按 id 去重：同一道题出现在多轮里只算一条）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ noteId?: string }} [options]
 * @returns {object[]}
 */
export function listQuestions(db, options = {}) {
  const where = typeof options.noteId === 'string' && options.noteId !== '' ? 'WHERE s.note_id = ?' : ''
  const rows = db
    .prepare(
      `SELECT s.id AS set_id, s.note_id AS note_id, s.cards AS cards, n.title AS note_title
         FROM quiz_sets s JOIN notes n ON n.id = s.note_id
         ${where}
        ORDER BY s.created_at DESC, s.id DESC`,
    )
    .all(...(where === '' ? [] : [options.noteId]))
  const byId = new Map()
  for (const row of rows) {
    const cards = parseCards(row.cards)
    for (const card of cards) {
      const question = toQuestion({ card, noteId: row.note_id, noteTitle: row.note_title })
      // 新轮在前：同一个 id 只保留第一次见到的（最新一轮的内容）。
      if (!byId.has(question.id)) byId.set(question.id, question)
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * note 侧的「相关题目」清单：**只有 id / 标题 / 角度 / href**，没有任何统计。
 *
 * 空清单返回 `[]`——界面不显示空块，调用方也不需要判断。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @returns {{ id: string, title: string, angle: string, angleLabel: string, href: string }[]}
 */
export function relatedQuestionsFor(db, noteId) {
  return listQuestions(db, { noteId }).map((question) => ({
    id: question.id,
    title: question.title,
    angle: question.angle,
    angleLabel: question.angleLabel,
    href: question.href,
  }))
}

/**
 * 一道题（题目页/导出用），带 sourceNote 回链。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @returns {object|null}
 */
export function findQuestion(db, id) {
  return listQuestions(db).find((question) => question.id === id) ?? null
}

/**
 * @param {unknown} cards
 * @returns {any[]}
 */
function parseCards(cards) {
  if (typeof cards !== 'string') return []
  try {
    const parsed = JSON.parse(cards)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}
