/**
 * Quiz rounds: what was asked, from which version of the note.
 *
 * A round stores the note version it was built from (`note_rev`) so the history
 * is readable and traceable. It does **not** judge whether that round is still
 * good: t72 removed the automatic "this round is out of date" comparison. An
 * old round is kept exactly as it is, with **no status attached** — if the user
 * thinks a round is no good, deleting or asking for a new one is the user's
 * call, not the program's.
 *
 * @module study-notes/quizzes
 */
import crypto from 'node:crypto'

/**
 * Validate the authored questions and attach their existing note reference.
 */
export function buildQuestionCards(note, questions) {
  if (!Array.isArray(questions) || questions.length === 0) {
    throw new Error('需要 questions：至少提供一道写好的题目')
  }
  const pages = describePages(note.source?.page, note.source?.pageEnd)
  const source = {
    path: note.source?.path ?? null,
    pages,
    label: [fileName(note.source?.path), pages].filter(Boolean).join(' · '),
  }
  const images = note.images.map((ref) => ({ ref, url: `/study-notes/assets/${ref}` }))
  return Array.from(questions, (question, index) => {
    const fields = {}
    for (const key of ['kind', 'prompt', 'answer']) {
      const value = question?.[key]
      if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`第 ${index + 1} 题需要非空的 ${key}`)
      }
      fields[key] = value.trim()
    }
    const hint = typeof question.hint === 'string' ? question.hint.trim() || null : null
    return { index: index + 1, noteId: note.id, ...fields, hint, source, images }
  })
}

/** Read distinct angles without returning previous questions or their answers. */
export function listQuizAngles(db, noteId) {
  const rows = db.prepare(
    `SELECT DISTINCT card.value ->> '$.kind' AS angle
       FROM quiz_sets AS s, json_each(s.cards) AS card
      WHERE s.note_id = ? AND card.type = 'object'
        AND json_type(card.value, '$.kind') = 'text'
      ORDER BY angle`,
  ).all(noteId)
  return rows.map((row) => row.angle)
}

/**
 * Store a round. `noteRev` is read from the note, not passed by the caller.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ noteId: string, noteRev: number, cards: object[], createdBy?: string, now?: string }} input
 * @returns {object} The stored set.
 */
export function saveQuizSet(db, input) {
  const now = input.now ?? new Date().toISOString()
  const id = `q-${now.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}-${crypto.randomBytes(3).toString('hex')}`
  db.prepare(
    'INSERT INTO quiz_sets (id, note_id, note_rev, created_by, cards, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, input.noteId, Number(input.noteRev), input.createdBy ?? 'model', JSON.stringify(input.cards ?? []), now)
  return readQuizSet(db, id)
}

/**
 * One set as stored (no status is derived from the note's current revision).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @returns {object|null}
 */
export function readQuizSet(db, id) {
  const row = db.prepare('SELECT * FROM quiz_sets WHERE id = ?').get(id)
  return row === undefined ? null : projectSet(db, row)
}

/**
 * Every round made for one note, newest first. Old rounds are kept, always.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @param {{ limit?: number }} [options]
 * @returns {object[]}
 */
export function listQuizSets(db, noteId, options = {}) {
  const rows = db
    .prepare('SELECT * FROM quiz_sets WHERE note_id = ? ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(noteId, clampLimit(options.limit))
  return rows.map((row) => projectSet(db, row))
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any} row
 * @returns {object}
 */
function projectSet(db, row) {
  const note = db.prepare('SELECT rev FROM notes WHERE id = ?').get(row.note_id)
  const noteRev = note === undefined ? null : Number(note.rev ?? 1)
  return {
    id: row.id,
    noteId: row.note_id,
    noteRev: Number(row.note_rev),
    currentNoteRev: noteRev,
    createdBy: row.created_by,
    createdAt: row.created_at,
    cards: parseCards(row.cards),
  }
}

/**
 * @param {unknown} value
 * @returns {object[]}
 */
function parseCards(value) {
  if (typeof value !== 'string' || value === '') return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function clampLimit(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return 20
  return Math.min(Math.trunc(number), 100)
}

/**
 * @param {number|null|undefined} page
 * @param {number|null|undefined} pageEnd
 * @returns {string}
 */
export function describePages(page, pageEnd) {
  if (page === null || page === undefined) return ''
  if (pageEnd === null || pageEnd === undefined || pageEnd === page) return `P.${page}`
  return `P.${page}–${pageEnd}`
}

/**
 * @param {string|null|undefined} filePath
 * @returns {string}
 */
function fileName(filePath) {
  if (typeof filePath !== 'string' || filePath === '') return ''
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}
