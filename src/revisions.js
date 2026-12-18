/**
 * Note versions: every state a note has been in, and who put it there.
 *
 * Two jobs, one table:
 *
 * 1. **History** — design doc §4.12.2 asks that every edit record *who* changed
 *    it and *what* changed. `events` already stores the field names (t3); this
 *    module keeps the actual text of each version, because "回退到模型原稿"
 *    needs the model's draft back **verbatim** and a move of field names cannot
 *    restore a body.
 * 2. **The model's own draft** — `notes.model_rev` points at the last version
 *    the model authored. Reverting is: copy that version into the note as a new
 *    version (never rewrite history), attributed to the user.
 *
 * Nothing here is a second source of truth: `notes.body` stays the current
 * text; a revision row is an immutable snapshot beside it.
 *
 * @module study-notes/revisions
 */
import { uniqueStrings } from './db.js'

/** Actions a revision row can carry. */
export const REVISION_ACTIONS = Object.freeze(['create', 'edit', 'revert'])

/** Who a revision can be attributed to. */
export const REVISION_ACTORS = Object.freeze(['user', 'model', 'pipeline', 'system'])

/** Thrown when "revert to the model draft" has nothing to revert to. */
export class NoModelDraftError extends Error {
  constructor(noteId) {
    super(`这张笔记还没有模型原稿可回退：${noteId}（它从一开始就是你自己写的）`)
    this.name = 'NoModelDraftError'
    this.code = 'no-model-draft'
  }
}

/**
 * 要恢复的那一版不存在（t134）。
 *
 * 不静默「回退到最新版」——那会让用户以为自己恢复成功了。带上现有版本范围，
 * 让他知道能选哪些。
 */
export class RevisionNotFoundError extends Error {
  /**
   * @param {string} noteId
   * @param {number} rev
   * @param {{ min: number, max: number, count: number }} range
   */
  constructor(noteId, rev, range) {
    super(`第 ${rev} 版不存在（${noteId} 现在有第 ${range.min}–${range.max} 版，共 ${range.count} 版）`)
    this.name = 'RevisionNotFoundError'
    this.code = 'no-such-rev'
    this.range = range
  }
}

/** 版本号不是正整数（"abc"、1.5、0、-1 都算）。 */
export class InvalidRevisionError extends Error {
  /** @param {unknown} rev */
  constructor(rev) {
    super(`版本号要写成正整数，收到的是 ${JSON.stringify(rev)}`)
    this.name = 'InvalidRevisionError'
    this.code = 'bad-rev'
  }
}

/**
 * Record the note's first version. Called inside the same transaction as the
 * insert (see `createNote`), so a note never exists without its version 1.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ id: string, title: string, body: string, tags: string[]|string }} note
 * @param {{ actor?: string, now?: string }} [options]
 * @returns {object} The stored revision.
 */
export function recordCreate(db, note, options = {}) {
  const actor = normalizeActor(options.actor ?? 'model')
  const at = options.now ?? new Date().toISOString()
  insertRevision(db, {
    noteId: note.id,
    rev: 1,
    actor,
    action: 'create',
    changed: ['title', 'body', 'tags'],
    title: note.title,
    body: note.body,
    tags: note.tags,
    at,
  })
  // The model's own draft is the pointer `revert` moves back to.
  if (actor === 'model') db.prepare('UPDATE notes SET model_rev = 1 WHERE id = ?').run(note.id)
  return readRevision(db, note.id, 1)
}

/**
 * Snapshot the note as it is **now** as the next version.
 *
 * The caller is expected to have written the new fields already (that is what
 * `updateNote` does), so this reads the row back instead of trusting a patch.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @param {{ actor?: string, action?: string, changed?: string[], restoredFrom?: number|null, now?: string }} [options]
 * @returns {object|null} The new revision, or null when the note is gone.
 */
export function recordChange(db, noteId, options = {}) {
  const row = db.prepare('SELECT * FROM notes WHERE id = ?').get(noteId)
  if (row === undefined) return null
  const actor = normalizeActor(options.actor ?? 'user')
  const action = REVISION_ACTIONS.includes(options.action) ? options.action : 'edit'
  const at = options.now ?? new Date().toISOString()
  const rev = Number(row.rev ?? 1) + 1
  insertRevision(db, {
    noteId,
    rev,
    actor,
    action,
    changed: Array.isArray(options.changed) ? options.changed : [],
    restoredFrom: Number.isInteger(options.restoredFrom) ? options.restoredFrom : null,
    title: row.title,
    body: row.body,
    tags: row.tags,
    at,
  })
  db.prepare('UPDATE notes SET rev = ? WHERE id = ?').run(rev, noteId)
  if (actor === 'model') db.prepare('UPDATE notes SET model_rev = ? WHERE id = ?').run(rev, noteId)
  return readRevision(db, noteId, rev)
}

/**
 * Every version of one note, newest first.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @param {{ limit?: number, includeBody?: boolean }} [options]
 * @returns {object[]}
 */
export function listRevisions(db, noteId, options = {}) {
  const limit = clampLimit(options.limit)
  const rows = db
    .prepare('SELECT * FROM note_revisions WHERE note_id = ? ORDER BY rev DESC LIMIT ?')
    .all(noteId, limit)
  return rows.map((row) => projectRevision(row, options.includeBody === true))
}

/**
 * One version.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @param {number} rev
 * @returns {object|null}
 */
export function readRevision(db, noteId, rev) {
  const row = db
    .prepare('SELECT * FROM note_revisions WHERE note_id = ? AND rev = ?')
    .get(noteId, Number(rev))
  return row === undefined ? null : projectRevision(row, true)
}

/**
 * The last version the model wrote, or null when every version is the user's.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @returns {object|null}
 */
export function modelDraft(db, noteId) {
  const row = db
    .prepare("SELECT * FROM note_revisions WHERE note_id = ? AND actor = 'model' ORDER BY rev DESC LIMIT 1")
    .get(noteId)
  return row === undefined ? null : projectRevision(row, true)
}

/**
 * Restore the model's draft as a **new** version.
 *
 * History is append-only: the edit the user made stays in the list, and the
 * revert is itself an edit anyone can see. That is the difference between
 * "undo the last edit" and "pretend the last edit never happened".
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @param {{ now?: string, actor?: string }} [options]
 * @returns {{ noteId: string, rev: number, restoredFrom: number } | null}
 */
export function revertToModelDraft(db, noteId, options = {}) {
  const draft = modelDraft(db, noteId)
  if (draft === null) throw new NoModelDraftError(noteId)
  return restoreSnapshot(db, noteId, draft, options)
}

/**
 * 一张 note 现有版本的范围（给「恢复这一版」报错用）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @returns {{ min: number, max: number, count: number }}
 */
export function revisionRange(db, noteId) {
  const row = db
    .prepare('SELECT MIN(rev) AS min, MAX(rev) AS max, COUNT(*) AS count FROM note_revisions WHERE note_id = ?')
    .get(noteId)
  return { min: Number(row?.min ?? 0), max: Number(row?.max ?? 0), count: Number(row?.count ?? 0) }
}

/**
 * 恢复到**任意**一版（t134）：把那一版的 title/body/tags 写成**一条新修订**（rev + 1）。
 *
 * 与 `revertToModelDraft` 同一套账：历史只追加，恢复本身也是一版，谁都看得见
 * 「从第 N 版恢复」。旧版本一个都不删。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @param {unknown} rev 版本号（正整数；数字或数字字符串都收）
 * @param {{ now?: string, actor?: string }} [options]
 * @returns {{ noteId: string, rev: number, restoredFrom: number } | null} null = 没有这张 note
 * @throws {InvalidRevisionError} 版本号不是正整数
 * @throws {RevisionNotFoundError} 这一版不存在
 */
export function restoreRevision(db, noteId, rev, options = {}) {
  const note = db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId)
  if (note === undefined) return null

  const wanted = parseRevisionNumber(rev)
  const target = readRevision(db, noteId, wanted)
  if (target === null) throw new RevisionNotFoundError(noteId, wanted, revisionRange(db, noteId))

  return restoreSnapshot(db, noteId, target, options)
}

function restoreSnapshot(db, noteId, target, options) {
  const now = options.now ?? new Date().toISOString()
  const actor = options.actor === 'model' ? 'model' : 'user'
  db.exec('BEGIN IMMEDIATE')
  let revision
  try {
    const changed = ['title', 'body', 'tags']
    db.prepare('UPDATE notes SET title = ?, body = ?, tags = ?, updated_at = ? WHERE id = ?').run(
      target.title,
      target.body,
      JSON.stringify(target.tags),
      now,
      noteId,
    )
    revision = recordChange(db, noteId, { actor, action: 'revert', changed, restoredFrom: target.rev, now })
    db.prepare(
      'INSERT INTO events (note_id, at, action, actor, result) VALUES (?, ?, ?, ?, ?)',
    ).run(noteId, now, 'edit', actor, JSON.stringify({ changed, action: 'revert', restoredFrom: target.rev }))
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { noteId, rev: revision.rev, restoredFrom: target.rev }
}

/**
 * 版本号归一：只收正整数（含数字字符串）。
 *
 * @param {unknown} value
 * @returns {number}
 * @throws {InvalidRevisionError}
 */
function parseRevisionNumber(value) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 1) throw new InvalidRevisionError(value)
    return value
  }
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value.trim())) return Number(value.trim())
  throw new InvalidRevisionError(value)
}

/**
 * Does this note have a model draft that differs from what is on screen?
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ id: string, title: string, body: string, tags: string[] }} note
 * @returns {{ available: boolean, rev: number|null, differs: boolean }}
 */
export function modelDraftState(db, note) {
  const draft = modelDraft(db, note.id)
  if (draft === null) return { available: false, rev: null, differs: false }
  const differs =
    draft.title !== note.title ||
    draft.body !== note.body ||
    JSON.stringify(draft.tags) !== JSON.stringify(note.tags ?? [])
  return { available: true, rev: draft.rev, differs }
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   noteId: string, rev: number, actor: string, action: string, changed: string[],
 *   title: string, body: string, tags: string[]|string, at: string,
 * }} row
 * @returns {void}
 */
function insertRevision(db, row) {
  db.prepare(
    `INSERT INTO note_revisions (note_id, rev, actor, action, changed, title, body, tags, restored_from, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.noteId,
    row.rev,
    row.actor,
    row.action,
    JSON.stringify(uniqueStrings(row.changed)),
    row.title,
    row.body,
    typeof row.tags === 'string' ? row.tags : JSON.stringify(uniqueStrings(row.tags)),
    row.restoredFrom ?? null,
    row.at,
  )
}

/**
 * @param {any} row
 * @param {boolean} includeBody
 * @returns {object}
 */
function projectRevision(row, includeBody) {
  const revision = {
    rev: Number(row.rev),
    actor: row.actor,
    action: row.action,
    changed: parseArray(row.changed),
    title: row.title,
    at: row.at,
    chars: String(row.body ?? '').length,
    // t134：这一版是「从第 N 版恢复」来的，N 就写在这里；别的版本是 null。
    restoredFrom: row.restored_from === null || row.restored_from === undefined ? null : Number(row.restored_from),
  }
  if (includeBody) {
    revision.body = row.body
    revision.tags = parseArray(row.tags)
  }
  return revision
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function parseArray(value) {
  if (typeof value !== 'string' || value === '') return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? uniqueStrings(parsed) : []
  } catch {
    return []
  }
}

/**
 * @param {unknown} actor
 * @returns {string}
 */
function normalizeActor(actor) {
  return REVISION_ACTORS.includes(actor) ? actor : 'user'
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function clampLimit(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return 50
  return Math.min(Math.trunc(number), 200)
}
