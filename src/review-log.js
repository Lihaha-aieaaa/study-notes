/**
 * The review ledger, the parameter versions, and the atomic switch.
 *
 * ## The user's rule (2026-11-08)
 *
 * Fitting parameters from history is out of scope, but **changing parameters
 * must work**. That is only safe when the schedule is a *derived value*: every
 * review appends one immutable event (time, grade, which parameter version was
 * in force, the state before and after), and the schedule is whatever
 * `replay(events, params)` says. So:
 *
 *  - `review_log` is append-only for the lifetime of its note (enforced by SQLite triggers, not only by this
 *    module) — history is fact, parameters are interpretation;
 *  - `fsrs_params` holds one row per parameter version, `fsrs_active` says which
 *    one is in force, `review_state.params_version` says which one produced the
 *    numbers a note currently shows;
 *  - switching parameters = replay everything under the new version, then write
 *    the whole result in **one transaction** (`activateParams`);
 *  - rolling back = switch the active version back and replay again — there is
 *    no state snapshot anywhere, which is exactly what makes "换回去就行" true.
 *
 * @module study-notes/review-log
 */
import { createHash } from 'node:crypto'
import { effectiveReviewEvents, GRADE_LABELS, DEFAULT_PARAMS, DEFAULT_PARAMS_VERSION, LEGACY_PARAMS_VERSION, FsrsError, daysBetween, initialState, replay, sanitizeParams, scheduleNext } from './fsrs.js'

/** Grade must be one of the four FSRS grades. */
const GRADES = new Set([1, 2, 3, 4])

const UPDATE_REVIEW_STATE =
  'UPDATE review_state SET stability = ?, stability_fast = ?, difficulty = ?, due = ?, last_grade = ?, reviews = ?, lapses = ?, params_version = ?, learning_step = ?, good_count = ? WHERE note_id = ?'

/** Thrown for ledger / parameter problems the caller should relay verbatim. */
export class ReviewLogError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message)
    this.name = 'ReviewLogError'
    this.code = code
  }
}

/**
 * Register one parameter version. Idempotent for the same JSON; refuses to
 * silently replace a version that already means something else.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ version: string, params: object, label?: string|null, now?: string }} input
 * @returns {{ version: string, params: object, label: string|null, createdAt: string }}
 */
export function registerParams(db, input) {
  const version = String(input?.version ?? '').trim()
  if (version === '') throw new ReviewLogError('参数版本号不能为空（例如 v1 / 2026-11-08-default）', 'missing-version')
  const params = sanitizeParams(input.params)
  const now = input.now ?? new Date().toISOString()
  const existing = db.prepare('SELECT * FROM fsrs_params WHERE version = ?').get(version)
  if (existing !== undefined) {
    if (existing.params !== JSON.stringify(params)) {
      throw new ReviewLogError(
        `参数版本 ${version} 已经存在且参数不同：版本号是身份，不能改内容，请换一个新版本号`,
        'version-conflict',
      )
    }
    return toParamsRow(existing)
  }
  db.prepare('INSERT INTO fsrs_params (version, params, label, created_at) VALUES (?, ?, ?, ?)').run(
    version,
    JSON.stringify(params),
    input.label ?? null,
    now,
  )
  return { version, params, label: input.label ?? null, createdAt: now }
}

/**
 * One parameter version, or undefined.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} version
 * @returns {{ version: string, params: object, label: string|null, createdAt: string }|undefined}
 */
export function getParams(db, version) {
  const row = db.prepare('SELECT * FROM fsrs_params WHERE version = ?').get(version)
  return row === undefined ? undefined : toParamsRow(row)
}

/**
 * Every parameter version, newest first.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {object[]}
 */
export function listParams(db) {
  return db.prepare('SELECT * FROM fsrs_params ORDER BY created_at DESC, version ASC').all().map(toParamsRow)
}

/**
 * The parameter version currently in force, or null when nothing was activated.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {string|null}
 */
export function currentVersion(db) {
  const row = db.prepare('SELECT version FROM fsrs_active WHERE id = 1').get()
  return row === undefined ? null : String(row.version)
}

/**
 * The parameter set in force, with its JSON — what a parameter card shows and
 * what `previewNext()` needs.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ version: string, params: object, label: string|null, createdAt: string }|null}
 */
export function activeParams(db) {
  const version = currentVersion(db)
  return version === null ? null : (getParams(db, version) ?? null)
}

/**
 * Register the built-in parameter set and activate it when nothing is active.
 *
 * Called on first use, so a fresh database has a defined interpretation instead
 * of an empty `fsrs_active`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ now?: string }} [options]
 * @returns {string} The active version.
 */
export function ensureDefaultParams(db, options = {}) {
  const now = options.now ?? new Date().toISOString()
  registerParams(db, { version: DEFAULT_PARAMS_VERSION, params: DEFAULT_PARAMS, label: '内置默认（FSRS-7）', now })
  const active = currentVersion(db)
  if (active === null) {
    db.prepare('INSERT INTO fsrs_active (id, version, activated_at) VALUES (1, ?, ?)').run(DEFAULT_PARAMS_VERSION, now)
    return DEFAULT_PARAMS_VERSION
  }
  return active
}

/**
 * Append one review event. Grades are appended while the note exists.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   noteId: string,
 *   grade: number,
 *   at: string,
 *   paramsVersion: string|null,
 *   stateBefore: object,
 *   stateAfter: object,
 *   elapsedDays?: number|null,
 *   scheduledDays?: number|null,
 *   source?: 'review'|'rebuild',
 * }} input
 * @returns {object} The stored row (with id).
 */
export function appendReview(db, input) {
  const noteId = String(input?.noteId ?? '').trim()
  if (noteId === '') throw new ReviewLogError('noteId 不能为空', 'missing-note')
  if (!GRADES.has(Math.trunc(Number(input.grade)))) {
    throw new ReviewLogError(`评分必须是 1–4（忘了/勉强/会了/太简单），收到 ${input.grade}`, 'bad-grade')
  }
  if (typeof input.at !== 'string' || Number.isNaN(Date.parse(input.at))) {
    throw new ReviewLogError(`复习时间必须由外层注入一个有效 ISO 时间，收到 ${JSON.stringify(input.at)}`, 'bad-at')
  }
  const note = db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId)
  if (note === undefined) throw new ReviewLogError(`没有这张笔记：${noteId}`, 'unknown-note')
  // t68：更正事件不改旧行，只追加。被更正的 event id 与它原来的评分记在
  // `state_before` 的 `__corrects` / `__previousGrade` 里——**不升 schema**，
  // 重放只替换明确指向的那次评分，保留其他日内复习。
  const before = { ...(input.stateBefore ?? {}) }
  if (Number.isFinite(Number(input.corrects)) && Number(input.corrects) > 0) {
    before.__corrects = Number(input.corrects)
    if (Number.isFinite(Number(input.previousGrade))) before.__previousGrade = Number(input.previousGrade)
  }
  const result = db
    .prepare(
      `INSERT INTO review_log (note_id, at, grade, params_version, state_before, state_after, elapsed_days, scheduled_days, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      noteId,
      input.at,
      Math.trunc(Number(input.grade)),
      input.paramsVersion ?? null,
      JSON.stringify(before),
      JSON.stringify(input.stateAfter ?? {}),
      Number.isFinite(input.elapsedDays) ? Number(input.elapsedDays) : null,
      Number.isFinite(input.scheduledDays) ? Number(input.scheduledDays) : null,
      input.source === 'rebuild' ? 'rebuild' : 'review',
    )
  // Same shape as `listReviewLog` returns: callers (and tool output schemas) see
  // one event shape, never the raw column names.
  return toEventRow(db.prepare('SELECT * FROM review_log WHERE id = ?').get(Number(result.lastInsertRowid)))
}

/**
 * The ledger, oldest first (or one note's slice of it).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ noteId?: string, limit?: number }} [options]
 * @returns {object[]}
 */
export function listReviewLog(db, options = {}) {
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.min(Math.trunc(Number(options.limit)), 10000)
    : 10000
  const where = typeof options.noteId === 'string' && options.noteId !== '' ? 'WHERE note_id = ?' : ''
  const params = where === '' ? [] : [options.noteId]
  return db
    .prepare(`SELECT * FROM review_log ${where} ORDER BY at ASC, id ASC LIMIT ?`)
    .all(...params, limit)
    .map(toEventRow)
}

/** One event for write verification, without loading/truncating the whole ledger. */
export function getReviewEvent(db, id) {
  const row = db.prepare('SELECT * FROM review_log WHERE id = ?').get(id)
  return row === undefined ? undefined : toEventRow(row)
}

/**
 * One day's ledger, newest first — what the queue needs to know about today:
 * which notes were already reviewed and what the last grades were.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} day `YYYY-MM-DD` (the caller decides the day boundary).
 * @returns {object[]}
 */
export function todaysEvents(db, day) {
  const prefix = String(day ?? '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(prefix)) {
    throw new ReviewLogError(`day 必须是 YYYY-MM-DD，收到 ${JSON.stringify(day)}`, 'bad-day')
  }
  const start = `${prefix}T00:00:00.000Z`
  const next = new Date(Date.parse(`${prefix}T00:00:00.000Z`) + 86400000).toISOString()
  return db
    .prepare('SELECT * FROM review_log WHERE at >= ? AND at < ? ORDER BY at DESC, id DESC')
    .all(start, next)
    .map(toEventRow)
}

/**
 * Every note id that still exists.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {string[]}
 */
export function listNoteIds(db) {
  return db.prepare('SELECT id FROM notes ORDER BY created_at ASC, id ASC').all().map((row) => String(row.id))
}

/**
 * Current scheduling rows, as `noteId -> state`.
 *
 * `lastReviewAt` is not stored in `review_state`; replay derives it from the
 * ledger, and this projection leaves it null on purpose (it is not a fact of the
 * row, it is a fact of the history).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {Map<string, ReturnType<typeof initialState>>}
 */
export function readStates(db) {
  const states = new Map()
  for (const row of db.prepare('SELECT * FROM review_state').all()) {
    states.set(String(row.note_id), stateFromRow(row))
  }
  return states
}

function stateFromRow(row, lastReviewAt = null) {
  return {
    learningStep: Number(row?.learning_step ?? -1), goodCount: Number(row?.good_count ?? 0),
    stability: Number(row?.stability ?? 0), stabilityFast: Number(row?.stability_fast ?? 0),
    difficulty: Number(row?.difficulty ?? 0), due: row?.due ?? null,
    lastGrade: row?.last_grade == null ? null : Number(row.last_grade),
    reviews: Number(row?.reviews ?? 0), lapses: Number(row?.lapses ?? 0),
    preset: String(row?.preset ?? 'quiz'), lastReviewAt, paramsVersion: row?.params_version ?? null,
  }
}

function reviewContext(db, noteId) {
  const row = db.prepare('SELECT * FROM review_state WHERE note_id = ?').get(noteId)
  if (!row) throw new ReviewLogError(`没有这张笔记：${noteId}`, 'unknown-note')
  const event = db.prepare('SELECT at FROM review_log WHERE note_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(noteId)
  const active = activeParams(db)
  return { state: stateFromRow(row, event?.at ?? null),
    params: active?.params ?? DEFAULT_PARAMS, version: active?.version ?? DEFAULT_PARAMS_VERSION }
}

/** Read-only four-way preview, for conversation tools. Never registers parameters. */
export function previewGrades(db, noteId, at) {
  const { state, params, version } = reviewContext(db, noteId)
  const elapsedDays = state.lastReviewAt === null ? 0 : daysBetween(state.lastReviewAt, at, params)
  const options = Object.entries(GRADE_LABELS).map(([key, label]) => {
    const grade = Number(key)
    const next = scheduleNext({ state, grade, elapsedDays, at, params, paramsVersion: version })
    return { grade, label, due: next.state.due, intervalDays: next.intervalDays,
      graduating: state.learningStep >= 0 && params.learningSteps.length > 0 && next.state.learningStep === -1 }
  })
  return { noteId, at, paramsVersion: version, learningStep: state.learningStep, goodCount: state.goodCount,
    stepCount: params.learningSteps.length, options }
}

/**
 * Replay the whole ledger under one parameter version **without writing**.
 *
 * This is the rollback mechanism: nothing is stored per version, so "回到旧参数
 * 的样子" is this function plus the atomic write below.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} version
 * @returns {Map<string, ReturnType<typeof initialState>>}
 */
export function replayUnder(db, version) {
  const params = getParams(db, version)
  if (params === undefined) throw new ReviewLogError(`没有这个参数版本：${version}`, 'unknown-version')
  return replayWithParams(db, params.params, version)
}

/** Complete ledger for replay, including explicit correction references; no display limit. */
function replayNotes(db) {
  return [...readStates(db)].map(([noteId, state]) => ({ noteId, preset: state.preset, learningStep: state.learningStep }))
}

function reviewEvents(db, noteId) {
  const rows = noteId === undefined
    ? db.prepare('SELECT id, note_id, at, grade, state_before FROM review_log').all()
    : db.prepare('SELECT id, note_id, at, grade, state_before FROM review_log WHERE note_id = ?').all(noteId)
  return rows.map((row) => ({ id: row.id, noteId: row.note_id, at: row.at, grade: row.grade,
    stateBefore: safeJson(row.state_before), corrects: safeJson(row.state_before).__corrects ?? null }))
}

/** Rebuild from facts, refusing to erase learned state when history is missing. */
export function replayWithParams(db, params, version) {
  const states = replay({ notes: replayNotes(db), events: reviewEvents(db), params, paramsVersion: version })
  for (const [noteId, state] of readStates(db)) {
    if (state.reviews > (states.get(noteId)?.reviews ?? 0)) {
      throw new ReviewLogError(`笔记 ${noteId} 的评分历史不完整，不能重算或切换算法`, 'incomplete-history')
    }
  }
  return states
}

/** Parameter identities are internal; the user only supplies values or an existing version. */
export function applyParams(db, input, options = {}) {
  const params = sanitizeParams(input)
  const existing = listParams(db).find(entry => JSON.stringify(entry.params) === JSON.stringify(params))
  const version = existing?.version ?? `fsrs-${params.w.length === 34 ? '7' : '4.5'}-${createHash('sha256').update(JSON.stringify(params)).digest('hex')}`
  return activateParams(db, version, { ...options, params })
}

/**
 * Switch the active parameter version atomically.
 *
 * The whole point: compute everything first (pure replay), then write all rows
 * and the active-version row in **one transaction**. A failure anywhere leaves
 * the database exactly as it was — no half-new, half-old schedule.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} version
 * @param {{ now?: string, params?: object }} [options]
 * @returns {{ version: string, activatedAt: string, notes: number }}
 */
export function activateParams(db, version, options = {}) {
  const now = options.now ?? new Date().toISOString()
  db.exec('BEGIN IMMEDIATE')
  try {
    if (options.params) registerParams(db, { version, params: options.params, now })
    const states = replayUnder(db, version)
    writeReplayedParams(db, version, states, now)
    db.exec('COMMIT')
    return { version, activatedAt: now, notes: states.size }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function writeReplayedParams(db, version, states, now, preserve = null) {
  const update = db.prepare(UPDATE_REVIEW_STATE)
  for (const [noteId, state] of states) {
    if (state.reviews === 0) continue
    const schedule = preserve?.get(noteId) ?? state
    update.run(state.stability, state.stabilityFast, state.difficulty,
      schedule.due, schedule.lastGrade, schedule.reviews, schedule.lapses, version, state.learningStep, state.goodCount, noteId)
  }
  db.prepare(
    'INSERT INTO fsrs_active (id, version, activated_at) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version, activated_at = excluded.activated_at',
  ).run(version, now)
}

// v16 changes the meaning of steps from review-count overrides to Anki steps.
export function upgradeLearningParams(db) {
  const obsoleteDefaults = [[10 / 1440, 3 / 24, 12 / 24, 58 / 24], [10 / 1440, 3 / 24, 1]]
  for (const row of db.prepare('SELECT version, params FROM fsrs_params').all()) {
    const raw = safeJson(row.params)
    if (Array.isArray(raw.learningSteps) && obsoleteDefaults.some(steps => JSON.stringify(steps.map(day => Math.round(day * 86400000))) === JSON.stringify(raw.learningSteps.map(day => Math.round(Number(day) * 86400000))))) {
      raw.learningSteps = DEFAULT_PARAMS.learningSteps
    }
    db.prepare('UPDATE fsrs_params SET params = ? WHERE version = ?').run(JSON.stringify(sanitizeParams(raw)), row.version)
  }
}

// v15 data migration, inside the database's existing migration transaction.
// Incomplete pre-ledger notes retain their schedule; never manufacture missing grades.
export function upgradeIntradaySchedules(db) {
  const active = activeParams(db)
  if (!active) return
  const before = readStates(db)
  const states = replay({ notes: replayNotes(db), events: reviewEvents(db), params: active.params, paramsVersion: active.version })
  for (const [id, state] of states) {
    if (state.reviews > 0 && before.get(id).reviews <= state.reviews) writeReviewState(db, id, state)
  }
}

// Called inside the schema migration transaction. Rebuild only the built-in
// default, with the review history required by the dual-trace model.
export function upgradeDefaultParams(db) {
  if (currentVersion(db) !== LEGACY_PARAMS_VERSION) return
  const before = readStates(db)
  const events = reviewEvents(db)
  const counts = new Map()
  for (const event of events) counts.set(event.noteId, (counts.get(event.noteId) ?? 0) + 1)
  for (const [noteId, state] of before) {
    if (state.reviews > (counts.get(noteId) ?? 0)) return
  }
  const now = new Date().toISOString()
  registerParams(db, { version: DEFAULT_PARAMS_VERSION, params: DEFAULT_PARAMS, label: '内置默认（FSRS-7）', now })
  const states = replay({ notes: replayNotes(db), events, params: DEFAULT_PARAMS, paramsVersion: DEFAULT_PARAMS_VERSION })
  writeReplayedParams(db, DEFAULT_PARAMS_VERSION, states, now, before)
}

/**
 * Record one review: append the event and move that note's schedule, in one
 * transaction.
 *
 * The event carries the parameter version in force *at review time* and the
 * state before it, so a later parameter change can explain this grade instead of
 * rewriting it.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ noteId: string, grade: number, at: string, paramsVersion?: string }} input
 * @returns {{ event: object, state: ReturnType<typeof initialState> }}
 */
/**
 * 更正一次已经记过的评分（t68）——**追加**一条事件，旧行不动。
 *
 * 用被更正事件自己的 `at` 与 `state_before` 重算排期：更正的是"那一次评分"，
 * 不是新增一次复习。重放时只替换被指向的那一次，之后的真实复习照常重算。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ eventId: number, grade: number }} input
 * @returns {{ event: object, state: object, corrected: object }}
 */
export function recordCorrection(db, input) {
  const eventId = Math.trunc(Number(input?.eventId))
  if (!Number.isFinite(eventId) || eventId <= 0) {
    throw new ReviewLogError('eventId 必须是被更正那条复习事件的编号', 'bad-event')
  }
  const original = db.prepare('SELECT * FROM review_log WHERE id = ?').get(eventId)
  if (original === undefined) throw new ReviewLogError(`没有这条复习事件：${eventId}`, 'unknown-event')
  const grade = Math.trunc(Number(input.grade))
  if (!GRADES.has(grade)) {
    throw new ReviewLogError(`评分必须是 1–4（忘了/勉强/会了/太简单），收到 ${input.grade}`, 'bad-grade')
  }
  const noteId = String(original.note_id)
  const version = currentVersion(db) ?? original.params_version ?? ensureDefaultParams(db)
  const params = getParams(db, version)
  if (params === undefined) throw new ReviewLogError(`没有这个参数版本：${version}`, 'unknown-version')

  if (input.noteId !== undefined && input.noteId !== noteId) {
    throw new ReviewLogError('更正事件不属于指定笔记', 'wrong-note')
  }
  const history = reviewEvents(db, noteId)
  const byId = new Map(history.map(event => [event.id, event]))
  let root = byId.get(eventId)
  const visited = new Set()
  while (root?.corrects != null) {
    if (visited.has(root.id)) throw new ReviewLogError('评分更正链循环', 'incomplete-history')
    visited.add(root.id)
    root = byId.get(root.corrects)
  }
  if (!root) throw new ReviewLogError('评分历史不完整', 'incomplete-history')
  // With no preceding events, replay must start where this original review
  // started, not at the note's present step (which may already be graduated).
  const notes = replayNotes(db).filter(note => note.noteId === noteId)
    .map(note => ({ ...note, learningStep: root.stateBefore?.learningStep ?? -1 }))
  const preceding = effectiveReviewEvents(history).filter(event =>
    event.at < root.at || (event.at === root.at && event.id < root.id))
  const before = replay({ notes, events: preceding, params: params.params, paramsVersion: version }).get(noteId)
  const elapsedDays = before.lastReviewAt === null ? 0 : daysBetween(before.lastReviewAt, root.at, params.params)
  const next = scheduleNext({ state: before, grade, elapsedDays, at: root.at, params: params.params, paramsVersion: version })

  db.exec('BEGIN IMMEDIATE')
  try {
    const event = appendReview(db, {
      noteId,
      grade,
      at: String(original.at),
      paramsVersion: version,
      stateBefore: before,
      stateAfter: next.state,
      elapsedDays,
      scheduledDays: next.intervalDays,
      source: 'review',
      corrects: eventId,
      previousGrade: Number(original.grade),
    })
    const state = replay({ notes, events: [...history, event], params: params.params, paramsVersion: version }).get(noteId)
    writeReviewState(db, noteId, state)
    db.exec('COMMIT')
    return { event, state, corrected: { id: eventId, grade: Number(original.grade) } }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function recordGrade(db, input) {
  const noteId = String(input?.noteId ?? '').trim()
  const note = db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId)
  if (note === undefined) throw new ReviewLogError(`没有这张笔记：${noteId}`, 'unknown-note')
  const version = input.paramsVersion ?? currentVersion(db) ?? ensureDefaultParams(db)
  const params = getParams(db, version)
  if (params === undefined) throw new ReviewLogError(`没有这个参数版本：${version}`, 'unknown-version')

  const { state: before } = reviewContext(db, noteId)
  const elapsedDays = before.lastReviewAt === null ? 0 : daysBetween(before.lastReviewAt, input.at, params.params)
  const next = scheduleNext({
    state: before,
    grade: input.grade,
    elapsedDays,
    at: input.at,
    params: params.params,
    paramsVersion: version,
  })

  db.exec('BEGIN IMMEDIATE')
  try {
    const event = appendReview(db, {
      noteId,
      grade: input.grade,
      at: input.at,
      paramsVersion: version,
      stateBefore: before,
      stateAfter: next.state,
      elapsedDays,
      scheduledDays: next.intervalDays,
      source: 'review',
    })
    writeReviewState(db, noteId, next.state)
    db.exec('COMMIT')
    return { event, state: next.state }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function writeReviewState(db, noteId, state) {
  db.prepare(UPDATE_REVIEW_STATE).run(state.stability, state.stabilityFast, state.difficulty, state.due, state.lastGrade,
    state.reviews, state.lapses, state.paramsVersion, state.learningStep, state.goodCount, noteId)
}

/**
 * "When is this note due next, under this parameter version?" — the read-only
 * question a parameter card asks before the user commits to a switch.
 *
 * @param {{ state: object, grade: number, elapsedDays: number, at: string, params: object }} input
 * @returns {{ due: string|null, intervalDays: number, stability: number }}
 */
export function previewNext(input) {
  const params = sanitizeParams(input.params)
  const next = scheduleNext({ ...input, params })
  return { due: next.state.due, intervalDays: next.intervalDays, stability: next.state.stability }
}

/**
 * One ledger row in the shape every reader gets.
 *
 * The raw row is snake_case with JSON-encoded columns; leaking that shape once
 * (t29) put `stateBefore: undefined` into a tool result and the Host rejected the
 * whole call as "not lossless JSON". This projector is the only place the
 * mapping lives.
 *
 * @param {any} row
 * @returns {object}
 */
function toEventRow(row) {
  const before = safeJson(row.state_before) ?? {}
  const { __corrects: corrects, __previousGrade: previousGrade, ...cleanBefore } = before
  return {
    id: Number(row.id),
    noteId: row.note_id,
    at: row.at,
    grade: Number(row.grade),
    paramsVersion: row.params_version,
    // t68：这条是不是一条更正（被更正的事件 id / 它原来的评分），以及干净的状态快照。
    corrects: Number.isFinite(Number(corrects)) ? Number(corrects) : null,
    previousGrade: Number.isFinite(Number(previousGrade)) ? Number(previousGrade) : null,
    isCorrection: corrects !== undefined,
    stateBefore: cleanBefore,
    stateAfter: safeJson(row.state_after),
    elapsedDays: row.elapsed_days,
    scheduledDays: row.scheduled_days,
    source: row.source,
  }
}

/**
 * @param {any} row
 * @returns {{ version: string, params: object, label: string|null, createdAt: string }}
 */
function toParamsRow(row) {
  return {
    version: String(row.version),
    params: safeJson(row.params),
    label: row.label ?? null,
    createdAt: row.created_at,
  }
}

/**
 * @param {unknown} value
 * @returns {any}
 */
function safeJson(value) {
  if (typeof value !== 'string' || value === '') return {}
  try {
    return JSON.parse(value)
  } catch {
    return {}
  }
}

/** Re-exported so callers do not need two imports for the common error type. */
export { FsrsError }
