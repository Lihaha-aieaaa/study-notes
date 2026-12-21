/**
 * The note layer: create / read / update / delete / search, with the source
 * anchor the design doc requires (§5 notes row, §4.12.2 "a note must be
 * editable, and every edit records who did it").
 *
 * Why this sits on top of `src/db.js` instead of inside it: `db.js` owns the
 * schema and the two primitives the schema tests exercise (`insertNote`,
 * `getNote`); this module owns the *domain* rules — which forms exist, how a
 * title is derived, what a source anchor looks like, which fields are
 * searchable. A route handler or a model tool calls this module, never SQL.
 *
 * One storage location only: every note row lives in
 * `$DSH_HOME/study-notes/study-notes.db`. No second index, no mirror file.
 *
 * @module study-notes/notes
 */
import crypto from 'node:crypto'

import { canonicalMaterialId, getNote, insertNote, uniqueStrings } from './db.js'
import { locateQuote } from './quote-locate.js'
import { recordChange, recordCreate } from './revisions.js'

/** Who produced a note. `pipeline` = the automatic split (§4.13). */
export const NOTE_ORIGINS = Object.freeze(['user', 'model', 'pipeline'])

/** Actions the `events` table accepts. */
export const EVENT_ACTIONS = Object.freeze(['view', 'answer', 'grade', 'edit'])

/** Longest title we derive automatically before an ellipsis. */
const DERIVED_TITLE_CHARS = 36

/** Default page size for search. */
export const DEFAULT_FIND_LIMIT = 20

/**
 * 一次检索的硬上限——**防的是"把整个库塞进上下文"，不是"只搜最近 100 张"**（t67）。
 *
 * 原来的 100 是个静默截断：`limit=1000` 和 `limit=100` 返回同一份数据，2000 张里第
 * 1500 张的词永远搜不到，还不报错。现在上限远高于真实库规模（一万张），并且
 * `searchNotes()` 一定会同时给出 `total` 与 `truncated`，超了也不静默。
 */
export const MAX_FIND_LIMIT = 10000

/**
 * Neighbour expansion budget for a query-scope graph (t48).
 *
 * A search that hits one note must be able to show "what is next to it", but a
 * hub note with 300 edges must not drag every outside note into a filtered graph.
 * So one hop is bounded in both dimensions, and the answer says when the bound
 * bit (`expansion.truncated`, with the reason).
 */
export const GRAPH_NEIGHBOR_MAX_EDGES = 200

/** How many neighbour nodes one query-scope graph may add at most. */
export const GRAPH_NEIGHBOR_MAX_NODES = 30

/**
 * The four ways the graph can be partitioned (user, 2026-11-08: 分区不是"多个视图"，
 * 是"换分组键" — 章节也只是其中一种).
 *
 * One list, used by the route (`?groupBy=`) and by the view builder, so an
 * unknown value can be refused with the full list in the message.
 */
export const GRAPH_GROUP_BY = Object.freeze(['tag', 'material', 'chapter', 'order'])

/** The default partition: knowledge points. */
export const DEFAULT_GROUP_BY = 'tag'

/** The region that catches everything a dimension cannot place. */
export const UNGROUPED_LABEL = '未分组'

/**
 * Validate a `groupBy` value.
 *
 * @param {unknown} value
 * @returns {'tag'|'material'|'chapter'|'order'}
 */
export function parseGroupBy(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') return DEFAULT_GROUP_BY
  if (!GRAPH_GROUP_BY.includes(raw)) {
    const error = new Error(
      `groupBy 只能是 ${GRAPH_GROUP_BY.join(' / ')} 之一，收到 ${JSON.stringify(value)}`,
    )
    error.code = 'bad-group-by'
    error.allowed = [...GRAPH_GROUP_BY]
    throw error
  }
  return /** @type {any} */ (raw)
}

/** The only place the graph's scope vocabulary is defined. */
export const GRAPH_SCOPES = Object.freeze({
  ALL: 'all',
  MATERIAL: 'material',
  QUERY: 'query',
  ROOTS: 'roots',
})

/**
 * A note id that is readable in a log and unique enough for one device.
 *
 * Shape: `n-<compact ISO instant>-<6 hex>`, e.g. `n-20261108T020456-9f3a1c`.
 * Sortable by creation time as a plain string, and safe in a URL path segment.
 *
 * @param {Date} [at]
 * @returns {string}
 */
export function newNoteId(at = new Date()) {
  const stamp = at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
  return `n-${stamp}-${crypto.randomBytes(3).toString('hex')}`
}

/**
 * First readable line of a body, used when no title was given.
 *
 * @param {string} body
 * @returns {string}
 */
export function deriveTitle(body) {
  const lines = String(body)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  // Placeholders are position markers, not content: a title made of them is
  // worse than no title at all, so a line that is only `[图]`/`[公式]` is
  // skipped rather than used verbatim.
  for (const line of lines) {
    const cleaned = line.replace(/\[(图|公式|\?)\]/g, '').trim()
    if (cleaned === '') continue
    return cleaned.length <= DERIVED_TITLE_CHARS ? cleaned : `${cleaned.slice(0, DERIVED_TITLE_CHARS)}…`
  }
  if (lines.length > 0) return lines[0].slice(0, DERIVED_TITLE_CHARS)
  return '未命名笔记'
}

/**
 * Normalise the source anchor a note carries.
 *
 * `path`/`page` stay on the note so the anchor survives even when the
 * `materials` row is forgotten; `materialId` is the join key back to the
 * registry. Paragraph indices are 1-based and inclusive, matching how the
 * reader numbers the blocks it collected.
 *
 * @param {{
 *   path?: string|null,
 *   page?: number|null,
 *   pageEnd?: number|null,
 *   materialId?: string|null,
 *   paraStart?: number|null,
 *   paraEnd?: number|null,
 *   selectionId?: string|null,
 * }} [source]
 * @returns {{ path: string|null, page: number|null, pageEnd: number|null, materialId: string|null, paraStart: number|null, paraEnd: number|null, selectionId: string|null }}
 */
export function normalizeSource(source = {}) {
  const page = toPositiveInt(source.page)
  const pageEnd = toPositiveInt(source.pageEnd)
  const paraStart = toPositiveInt(source.paraStart)
  const paraEnd = toPositiveInt(source.paraEnd)
  return {
    path: typeof source.path === 'string' && source.path.trim() !== '' ? source.path : null,
    page: page === null ? null : pageEnd === null ? page : Math.min(page, pageEnd),
    pageEnd: pageEnd === null ? page : Math.max(page ?? 0, pageEnd),
    materialId: typeof source.materialId === 'string' && source.materialId.trim() !== '' ? source.materialId : null,
    paraStart,
    paraEnd: paraEnd === null ? paraStart : Math.max(paraStart ?? 0, paraEnd),
    selectionId: typeof source.selectionId === 'string' && source.selectionId.trim() !== '' ? source.selectionId : null,
  }
}


/** Resolve page references through the caller's existing material reader. */
export function resolveNoteSources(sources, loadMaterial) {
  if (!Array.isArray(sources)) throw new Error('sources 必须是来源列表。')
  const materials = new Map()
  return Array.from(sources, (source) => {
    const materialId = typeof source?.materialId === 'string' ? source.materialId.trim() : ''
    if (!materialId) throw new Error('来源需要资料编号 materialId。')
    if (!materials.has(materialId)) materials.set(materialId, loadMaterial(materialId))
    const payload = materials.get(materialId)
    if (payload?.ok !== true) throw new Error('来源资料不存在或无法读取。')
    const pageEnd = source.pageEnd ?? source.page
    if (!Number.isInteger(source.page) || !Number.isInteger(pageEnd) || source.page < 1 || pageEnd < source.page
      || !payload.pages.some((page) => page.index === source.page) || !payload.pages.some((page) => page.index === pageEnd)) {
      throw new Error('来源页码不在资料范围内。')
    }
    return { materialId: payload.material?.id ?? materialId, page: source.page, pageEnd, path: payload.material?.path ?? null }
  })
}

/**
 * Replace unverified anchors. Verified quotes and their anchors are stored
 * together, so a generic anchor replacement cannot invalidate their evidence.
 */
export function replaceNoteSources(db, noteId, sources) {
  db.exec('BEGIN IMMEDIATE')
  try {
    if (db.prepare('SELECT 1 FROM note_sources WHERE note_id = ? AND quote_verified = 1').get(noteId)) {
      throw new Error('已校验引文的来源不能直接替换')
    }
    writeNoteSources(db, noteId, Array.isArray(sources) ? sources.map((source) => normalizeSource(source)) : [])
    const updated = readNoteSources(db, noteId).map(projectSource)
    db.exec('COMMIT')
    return updated
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function writeNoteSources(db, noteId, sources) {
  const insert = db.prepare(`INSERT INTO note_sources
    (note_id, ord, material_id, path, page, page_end, para_start, para_end, selection_id, quote_text, quote_verified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  db.prepare('DELETE FROM note_sources WHERE note_id = ?').run(noteId)
  sources.forEach((entry, index) => {
    insert.run(noteId, index, entry.materialId, entry.path, entry.page, entry.pageEnd,
      entry.paraStart, entry.paraEnd, entry.selectionId, entry.quote ?? null, entry.verified === true ? 1 : 0)
  })
}

function readNoteSources(db, noteId) {
  return db.prepare('SELECT * FROM note_sources WHERE note_id = ? ORDER BY ord').all(noteId)
}

function projectSource(row) {
  return {
    materialId: row.material_id ?? null,
    path: row.path ?? null,
    page: row.page ?? null,
    pageEnd: row.page_end ?? null,
    paraStart: row.para_start ?? null,
    paraEnd: row.para_end ?? null,
    selectionId: row.selection_id ?? null,
  }
}

/**
 * Resolve the ordered quotes for one note. The caller supplies material
 * reading so the data layer does not depend on the tool or HTTP layer.
 */
export function resolveNoteParts(parts, loadMaterial) {
  if (!Array.isArray(parts) || parts.length === 0) throw new Error('parts 至少需要一段引文')
  if (typeof loadMaterial !== 'function') throw new Error('校验 parts 引文需要资料读取接口')
  const materials = new Map()
  return parts.map((part, offset) => {
    const fail = (reason) => new Error(`第 ${offset + 1} 段对不上：${reason}`)
    const materialId = typeof part?.materialId === 'string' ? part.materialId.trim() : ''
    if (materialId === '') throw fail('请给出这段的资料编号 materialId')
    for (const key of ['page', 'pageEnd', 'para', 'paraStart', 'paraEnd']) {
      if (part[key] !== undefined && (!Number.isInteger(part[key]) || part[key] < 1)) {
        throw fail(`${key} 必须是正整数`)
      }
    }
    if (!materials.has(materialId)) materials.set(materialId, loadMaterial(materialId))
    const payload = materials.get(materialId)
    if (payload?.ok !== true) throw fail(payload?.error ?? '无法读取该资料')
    const located = locateQuote(payload.pages, {
      quote: part.quote,
      page: part.page,
      pageEnd: part.pageEnd,
      paraStart: part.para ?? part.paraStart,
      paraEnd: part.para ?? part.paraEnd,
    })
    if (!located.ok) throw fail(located.message)
    return {
      ...normalizeSource({ ...located, materialId: payload.material?.id ?? materialId, path: payload.material?.path }),
      quote: located.matchedQuote,
      verified: true,
    }
  })
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function toPositiveInt(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return null
  return Math.trunc(number)
}

/**
 * Create one note.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   title?: string,
 *   body?: string,
 *   parts?: object[],
 *   tags?: string[],
 *   images?: string[],
 *   source?: Parameters<typeof normalizeSource>[0],
 *   origin?: 'user'|'model'|'pipeline',
 *   skill?: { name?: string, version?: string },
 *   push?: boolean,
 *   id?: string,
 *   now?: string,
 * }} input
 * @param {{loadMaterial?: (materialId: string) => object}} [options]
 * @returns {ReturnType<typeof readNote>}
 */
export function createNote(db, input, options = {}) {
  const parts = input.parts === undefined ? null : resolveNoteParts(input.parts, options.loadMaterial)
  const body = input.body ?? parts?.map((part) => part.quote).join('\n\n') ?? ''
  if (typeof body !== 'string') throw new Error('note body must be text')
  if (body.trim() === '') throw new Error('note body is empty: create a note from a selection or a parsed page, not from nothing')
  const origin = input.origin ?? 'model'
  if (!NOTE_ORIGINS.includes(origin)) {
    throw new Error(`note origin must be one of ${NOTE_ORIGINS.join(' / ')}, got ${JSON.stringify(origin)}`)
  }
  const now = input.now ?? new Date().toISOString()
  const source = parts?.[0] ?? normalizeSource(input.source)
  const title = typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim() : deriveTitle(body)
  const id = input.id ?? newNoteId(new Date(now))
  // "排进推送队列" is the create tool's third step, so the due time is part of
  // the insert — a note that is scheduled has a due date from the first
  // moment, and one that is not has none.
  const due = input.push === false ? null : now
  // 多来源：input.sources 是这个 note 的全部锚点；不传就用单来源 source。
  const allSources = parts ?? (Array.isArray(input.sources) && input.sources.length > 0
    ? input.sources.map((entry) => normalizeSource(entry))
    : [{ ...source, quote: input.source?.quote }])
  const tags = uniqueStrings(input.tags)
  insertNote(db, {
    id,
    title,
    body,
    sourcePath: source.path,
    sourcePage: source.page,
    sourcePageEnd: source.pageEnd,
    sourceMaterialId: source.materialId,
    sourceParaStart: source.paraStart,
    sourceParaEnd: source.paraEnd,
    tags,
    images: uniqueStrings(input.images),
    selectionId: source.selectionId,
    origin,
    skillName: input.skill?.name ?? null,
    skillVersion: input.skill?.version ?? null,
    due,
    now,
  }, () => {
    writeNoteSources(db, id, allSources)
    recordCreate(db, { id, title, body, tags }, { actor: origin, now })
  })
  return readNote(db, id)
}

/**
 * One note, projected for callers (JSON-safe, tags/images already parsed).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @returns {object|undefined}
 */
export function readNote(db, id) {
  if (typeof id !== 'string' || id.trim() === '') return undefined
  const row = getNote(db, id)
  return row === undefined ? undefined : projectNote(row, db)
}

/**
 * Turn a raw row into the shape tools and routes hand out.
 *
 * @param {any} row
 * @returns {object}
 */
export function projectNote(row, db) {
  // 单一真源 = note_sources。老的单来源列（source_material_id…）在新笔记上可能是空的，
  // 那时用第一个锚点补上——否则调用方（编辑器里的图片路径、默认页码跳转）会拿到 null，
  // 图片一律显示成「图丢了」（2026-11-09 实测）。
  const rows = typeof db === 'object' && db !== null ? readNoteSources(db, row.id) : []
  const sources = rows.map(projectSource)
  const parts = rows.filter((source) => source.quote_verified === 1)
    .map((source) => ({ ...projectSource(source), quote: source.quote_text, verified: true }))
  const primary = sources.length > 0
    ? sources[0]
    : {
        path: row.source_path ?? null,
        page: row.source_page ?? null,
        pageEnd: row.source_page_end ?? null,
        materialId: row.source_material_id ?? null,
        paraStart: row.source_para_start ?? null,
        paraEnd: row.source_para_end ?? null,
        selectionId: row.selection_id ?? null,
      }
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    parts,
    tags: parseJsonArray(row.tags),
    images: parseJsonArray(row.images),
    origin: row.origin ?? 'model',
    rev: Number(row.rev ?? 1),
    modelRev: row.model_rev === null || row.model_rev === undefined ? null : Number(row.model_rev),
    // projectNote 可能在无 db 的上下文被调用（列表/测试），那时退回单来源。
    sources: sources.length > 0 ? sources : (primary.materialId !== null || primary.path !== null || primary.page !== null ? [primary] : []),
    // 单来源视图：优先用第一个锚点（见函数开头）
    source: primary,
    skill: row.skill_name === null && row.skill_version === null
      ? null
      : { name: row.skill_name ?? null, version: row.skill_version ?? null },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    review: {
      preset: row.preset ?? null,
      due: row.due ?? null,
      stability: row.stability ?? null,
      difficulty: row.difficulty ?? null,
      lastGrade: countOrNull(row.last_grade),
      reviews: countOrNull(row.reviews),
      lapses: countOrNull(row.lapses),
      // Which FSRS parameter version produced these numbers (t29). NULL means
      // "never scheduled yet" — not "the default version".
      paramsVersion: row.params_version ?? null,
    },
  }
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function countOrNull(value) {
  return value === null || value === undefined ? null : Number(value)
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
export function parseJsonArray(value) {
  if (typeof value !== 'string' || value === '') return []
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? uniqueStrings(parsed) : []
  } catch {
    return []
  }
}

/**
 * One human-readable line for the source anchor, e.g.
 * `人教五•四学制数学八年级下册 · P.42` or `P.42–44`.
 *
 * @param {{ title?: string, path?: string|null, page?: number|null, pageEnd?: number|null }} source
 * @returns {string}
 */
export function describeSource(source) {
  const book = typeof source.title === 'string' && source.title !== ''
    ? source.title
    : baseName(source.path)
  const pages = describePages(source.page, source.pageEnd)
  return [book, pages].filter(Boolean).join(' · ')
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
function baseName(filePath) {
  if (typeof filePath !== 'string' || filePath === '') return ''
  const parts = filePath.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

export class NoteRevisionConflictError extends Error {
  constructor() {
    super('这张笔记已更新，请读取最新版本后再保存。')
  }
}

/**
 * Update one note and record who changed what (§4.12.2).
 *
 * `events.result` holds a JSON object of changed field names, never the field
 * values: the history answers "谁改的、改了什么", and copying bodies into the
 * log would double the storage for no new information.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @param {{ title?: string, body?: string, tags?: string[], images?: string[], sources?: object[] }} patch
 * @param {{ actor?: 'user'|'model', now?: string, expectedRev?: number }} [options]
 * @returns {object|undefined} The updated note, or undefined when it does not exist.
 */
export function updateNote(db, id, patch, options = {}) {
  const existing = readNote(db, id)
  if (existing === undefined) return undefined
  if (options.expectedRev !== undefined && options.expectedRev !== existing.rev) throw new NoteRevisionConflictError()
  const now = options.now ?? new Date().toISOString()
  const actor = options.actor ?? 'user'
  const sets = []
  const values = []
  const changed = []
  /** The version this edit produced (null when nothing changed). */
  let revision = null

  if (typeof patch.title === 'string' && patch.title.trim() !== '' && patch.title.trim() !== existing.title) {
    sets.push('title = ?')
    values.push(patch.title.trim())
    changed.push('title')
  }
  if (typeof patch.body === 'string' && patch.body !== existing.body) {
    if (patch.body.trim() === '') throw new Error('note body cannot be emptied; delete the note instead')
    sets.push('body = ?')
    values.push(patch.body)
    changed.push('body')
  }
  if (patch.tags !== undefined) {
    const tags = uniqueStrings(patch.tags)
    if (JSON.stringify(tags) !== JSON.stringify(existing.tags)) {
      sets.push('tags = ?')
      values.push(JSON.stringify(tags))
      changed.push('tags')
    }
  }
  if (patch.images !== undefined) {
    const images = uniqueStrings(patch.images)
    if (JSON.stringify(images) !== JSON.stringify(existing.images)) {
      sets.push('images = ?')
      values.push(JSON.stringify(images))
      changed.push('images')
    }
  }
  let sources
  if (patch.sources !== undefined) {
    if (!Array.isArray(patch.sources)) throw new Error('sources 必须是来源列表。')
    const previous = readNoteSources(db, id)
    sources = Array.from(patch.sources, (entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('来源必须是对象。')
      const source = normalizeSource(entry)
      // A retained page reference keeps its existing quote and finer anchor.
      const found = previous.findIndex((row) => row.material_id === source.materialId
        && row.path === source.path && row.page === source.page && row.page_end === source.pageEnd)
      if (found < 0) return source
      const [row] = previous.splice(found, 1)
      return { ...projectSource(row), quote: row.quote_text, verified: row.quote_verified === 1 }
    })
    if (JSON.stringify(sources.map(normalizeSource)) !== JSON.stringify(existing.sources.map(normalizeSource))) {
      changed.push('sources')
      const first = normalizeSource(sources[0])
      sets.push('source_material_id = ?', 'source_path = ?', 'source_page = ?', 'source_page_end = ?',
        'source_para_start = ?', 'source_para_end = ?', 'selection_id = ?')
      values.push(first.materialId, first.path, first.page, first.pageEnd,
        first.paraStart, first.paraEnd, first.selectionId)
    }
  }
  if (changed.length === 0) return existing

  db.exec('BEGIN IMMEDIATE')
  try {
    sets.push('updated_at = ?')
    values.push(now)
    const written = db.prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = ? AND rev = ?`).run(...values, id, existing.rev)
    if (written.changes !== 1) throw new NoteRevisionConflictError()
    if (changed.includes('sources')) writeNoteSources(db, id, sources)
    recordEvent(db, id, 'edit', { actor, result: JSON.stringify({ changed }), now })
    // The snapshot lives in the same transaction as the edit: a note whose
    // body changed but whose history did not is exactly the state the
    // "who changed what, and can I get the model draft back" promise forbids.
    revision = recordChange(db, id, {
      actor,
      action: options.action === 'revert' ? 'revert' : 'edit',
      changed,
      now,
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  const updated = readNote(db, id)
  if (updated !== undefined && revision !== null) {
    updated.revision = { rev: revision.rev, action: revision.action, changed: revision.changed }
  }
  return updated
}

/**
 * Delete one note. Review rows and events go with it (foreign keys + cascade).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @returns {boolean} Whether a row was removed.
 */
export function deleteNote(db, id) {
  const result = db.prepare('DELETE FROM notes WHERE id = ?').run(id)
  return Number(result.changes) > 0
}

/**
 * Record one line in the event log.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} noteId
 * @param {'view'|'answer'|'grade'|'edit'} action
 * @param {{ actor?: string, result?: string|null, now?: string }} [options]
 * @returns {void}
 */
export function recordEvent(db, noteId, action, options = {}) {
  if (!EVENT_ACTIONS.includes(action)) throw new Error(`unknown event action ${JSON.stringify(action)}`)
  db.prepare('INSERT INTO events (note_id, at, action, actor, result) VALUES (?, ?, ?, ?, ?)').run(
    noteId,
    options.now ?? new Date().toISOString(),
    action,
    options.actor ?? null,
    options.result ?? null,
  )
}

// A pending point is a short description of the step, never the answer,
// conversation or a grade. Only this subset of answer events is mutable.
const GAP_PREFIX = 'quiz-gap:'

export function readPracticeGaps(db, noteId) {
  return db.prepare(
    `SELECT id, result FROM events WHERE note_id = ? AND action = 'answer'
      AND actor = 'model' AND result GLOB ? ORDER BY id`,
  ).all(noteId, GAP_PREFIX + '*').map(({ id, result }) => ({ id, step: result.slice(GAP_PREFIX.length) }))
}

// Keep source locators off the routine prompt. One correction replaces just
// that note / course / topic / source; marks and personal gaps never enter here.
const EXAM_PREFIX = 'exam-evidence:'
const evidenceKey = row => JSON.stringify([row.course, row.topic, row.source])

export function readExamEvidence(db, noteId, details = false) {
  const rows = db.prepare(
    `SELECT id, result FROM events WHERE note_id = ? AND action = 'edit'
      AND actor = 'model' AND result GLOB ? ORDER BY id`,
  ).all(noteId, EXAM_PREFIX + '*').map(({ id, result }) => ({
    id, ...JSON.parse(result.slice(EXAM_PREFIX.length)),
  }))
  if (details) return rows
  const groups = new Map()
  for (const { course, topic, formulaSupport, task } of rows) {
    const key = JSON.stringify([course, topic, formulaSupport, task])
    const group = groups.get(key) ?? { course, topic, formulaSupport, task, sourceCount: 0 }
    group.sourceCount++
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function updateExamEvidence(db, noteId, change, now) {
  const { add = [], remove = [] } = change ?? {}
  if (!Array.isArray(add) || !Array.isArray(remove) || !(add.length || remove.length)) {
    throw new Error('请列出考法 add 或待撤的来源编号 remove。')
  }
  const items = new Map()
  for (const entry of add) {
    const item = {}
    for (const field of ['course', 'topic', 'formulaSupport', 'task']) {
      const value = entry?.[field]
      if (typeof value !== 'string' || !value.trim()) throw new Error('考法缺少 ' + field)
      item[field] = value.trim()
    }
    if (!Array.isArray(entry.sources) || !entry.sources.length) throw new Error('请提供可追溯的出处。')
    for (const raw of entry.sources) {
      if (typeof raw !== 'string' || !raw.trim()) throw new Error('请提供可追溯的出处。')
      const row = { ...item, source: raw.trim() }
      items.set(evidenceKey(row), row)
    }
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const existing = readExamEvidence(db, noteId, true)
    const byKey = new Map(existing.map(row => [evidenceKey(row), row]))
    const drop = new Set(remove)
    for (const id of drop) {
      const row = existing.find(r => r.id === id)
      if (!row || items.has(evidenceKey(row))) throw new Error('只能撤销本笔记的独立考法来源。')
      db.prepare('DELETE FROM events WHERE id = ? AND note_id = ?').run(id, noteId)
    }
    for (const [key, item] of items) {
      const previous = byKey.get(key)
      const result = EXAM_PREFIX + JSON.stringify(item)
      if (!previous) recordEvent(db, noteId, 'edit', { actor: 'model', result, now })
      else if (previous.task !== item.task || previous.formulaSupport !== item.formulaSupport) {
        db.prepare('UPDATE events SET result = ?, at = ? WHERE id = ?').run(result, now, previous.id)
      }
    }
    const result = readExamEvidence(db, noteId)
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** Apply a delta so that correcting one step cannot discard unrelated work. */
export function updatePracticeGaps(db, noteId, change, now) {
  const { add = [], resolved = [] } = change ?? {}
  if (!Array.isArray(add) || !Array.isArray(resolved) || (!add.length && !resolved.length)
    || !add.every(step => typeof step === 'string' && step.trim())
    || !resolved.every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new Error('请用 add 列出需再练的步骤，或用 resolved 指定已独立完成的记录编号。')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const pending = readPracticeGaps(db, noteId)
    const done = new Set(resolved)
    const seen = new Set()
    for (const { id, step } of pending) {
      if (done.has(id)) db.prepare('DELETE FROM events WHERE note_id = ? AND id = ?').run(noteId, id)
      else seen.add(step)
    }
    for (const step of new Set(add.map(s => s.trim()))) {
      if (!seen.has(step)) recordEvent(db, noteId, 'answer', { actor: 'model', result: GAP_PREFIX + step, now })
    }
    const remaining = readPracticeGaps(db, noteId)
    db.exec('COMMIT')
    return remaining
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * Search notes by title / body / tag.
 *
 * The three text filters are ANDed. With no filter at all this lists the most
 * recently updated notes, which is what "找一下我关于 XX 的笔记" degrades to
 * when the model passes nothing useful.
 *
 * `%` and `_` in the query are escaped so a search for "100%" is a literal
 * search, not a wildcard.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ query?: string, tag?: string, limit?: number, sourceMaterialId?: string }} [options]
 * @returns {object[]} Projected notes, newest first.
 */
/**
 * The WHERE clause shared by `findNotes()` and `countNotes()`, so "how many match"
 * and "which ones came back" can never disagree.
 *
 * @param {object} options
 * @returns {{ where: string[], values: any[] }}
 */
export function noteFilters(options = {}, db) {
  const where = []
  const values = []
  const query = typeof options.query === 'string' ? options.query.trim() : ''
  if (query !== '') {
    const like = `%${escapeLike(query)}%`
    // Title, body **and tags**: "找一下我关于法拉第的笔记" is a knowledge-point
    // question, and the knowledge point is a tag, not necessarily a word in
    // the body.
    where.push("(n.title LIKE ? ESCAPE '\\' OR n.body LIKE ? ESCAPE '\\' OR n.tags LIKE ? ESCAPE '\\')")
    values.push(like, like, like)
  }
  const tag = typeof options.tag === 'string' ? options.tag.trim() : ''
  if (tag !== '') {
    where.push("n.tags LIKE ? ESCAPE '\\'")
    values.push(`%"${escapeLike(tag)}"%`)
  }
  const materialId = typeof options.sourceMaterialId === 'string' ? options.sourceMaterialId.trim() : ''
  if (materialId !== '') {
    where.push(`(EXISTS (SELECT 1 FROM note_sources s WHERE s.note_id = n.id AND s.material_id = ?)
      OR (NOT EXISTS (SELECT 1 FROM note_sources s WHERE s.note_id = n.id) AND n.source_material_id = ?))`)
    const canonicalId = db === undefined ? materialId : canonicalMaterialId(db, materialId)
    values.push(canonicalId, canonicalId)
  }
  return { where, values }
}

/**
 * How many notes match the same filters `findNotes()` uses.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} [options]
 * @returns {number}
 */
export function countNotes(db, options = {}) {
  const { where, values } = noteFilters(options, db)
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM notes n ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}`)
    .get(...values)
  return Number(row?.n ?? 0)
}

/**
 * The graph's scope: which slice of the library it is meant to show.
 *
 * Material and search retain priority over the selected tag roots.
 */
export function graphScope(request = {}) {
  const materialId = typeof request.materialId === 'string' ? request.materialId.trim() : ''
  const query = typeof request.query === 'string' ? request.query.trim() : ''
  if (materialId !== '') {
    return { kind: GRAPH_SCOPES.MATERIAL, materialId, query, roots: [], label: `当前资料（${materialId}）` }
  }
  if (query !== '') {
    return { kind: GRAPH_SCOPES.QUERY, materialId: '', query, roots: [], label: `当前筛选「${query}」` }
  }
  const raw = Array.isArray(request.roots) ? request.roots
    : typeof request.roots === 'string' ? request.roots.split(',') : []
  const roots = [...new Set(raw.filter((root) => typeof root === 'string').map((root) => root.trim()).filter(Boolean))]
  if (roots.length > 0) {
    return { kind: GRAPH_SCOPES.ROOTS, materialId: '', query, roots, label: `范围：${roots.join(' + ')}` }
  }
  return { kind: GRAPH_SCOPES.ALL, materialId: '', query, roots: [], label: '全部笔记' }
}

/**
 * Split one tag into its path segments.
 *
 * `统计力学/系综/微正则` → `['统计力学', '系综', '微正则']`. Empty segments are
 * dropped (`a//b` = `a/b`), because a stray slash is a typo, not a level.
 *
 * @param {string} tag
 * @returns {string[]}
 */
export function tagSegments(tag) {
  return String(tag ?? '')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')
}

const CHAPTER_TAG_SEGMENT = /^(?:第(?:\d+|[零一二三四五六七八九十百]+)[章节周讲]|(?:week|lecture|l|ch|p)\.?\s*\d+|\d+(?:\.\d+)+)$/i

export function isChapterTagSegment(segment) {
  return CHAPTER_TAG_SEGMENT.test(segment)
}

export function tagInGraphRoots(tag, roots) {
  if (typeof tag !== 'string' || roots.length === 0) return false
  const path = tagSegments(tag).join('/')
  return roots.some((root) => path === root || path.startsWith(root + '/'))
}

/** Scan the tag column once for both the catalogue and the uncapped membership. */
function graphTagIndex(db, roots) {
  const available = new Set()
  const ids = new Set()
  const sql = roots.length > 0 ? 'SELECT id, tags FROM notes ORDER BY id ASC' : 'SELECT DISTINCT tags FROM notes'
  for (const { id, tags } of db.prepare(sql).iterate()) {
    for (const tag of parseJsonArray(tags)) {
      if (typeof tag !== 'string') continue
      const parts = tagSegments(tag)
      if (parts.length === 0) continue
      const chapterRoot = isChapterTagSegment(parts[0]) || (parts[0] === '章节' && parts.slice(1).some(isChapterTagSegment))
      if (!chapterRoot) available.add(parts[0])
      if (roots.length === 0 || ids.has(id)) continue
      const path = parts.join('/')
      if (roots.some((root) => path === root || path.startsWith(root + '/'))) ids.add(id)
    }
  }
  return { availableRoots: [...available].sort(), rootIds: ids }
}

function graphNotesById(db, ids) {
  if (ids.length === 0) return []
  return db.prepare(`SELECT n.* FROM json_each(?) AS requested JOIN notes n ON n.id = requested.value ORDER BY requested.key`)
    .all(JSON.stringify(ids))
    .map((row) => projectNote(row, db))
}

/**
 * Draw the entire requested scope by default. An explicit caller limit only
 * changes what is drawn, never which notes belong to the scope.
 */
export function notesForGraph(db, request = {}, options = {}) {
  const scope = graphScope(request)
  const requested = Number(options.limit)
  const limit = Number.isFinite(requested) && requested >= 1 ? Math.trunc(requested) : null
  const { availableRoots, rootIds } = graphTagIndex(db, scope.roots)
  const byRoots = scope.kind === GRAPH_SCOPES.ROOTS
  const expand = byRoots || scope.kind === GRAPH_SCOPES.QUERY
  const { where, values } = noteFilters({
    query: scope.kind === GRAPH_SCOPES.QUERY ? scope.query : '',
    sourceMaterialId: scope.materialId,
  }, db)
  const hitIds = byRoots ? [...rootIds] : db.prepare(
    `SELECT n.id FROM notes n ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY n.updated_at DESC, n.id DESC`,
  ).all(...values).map(({ id }) => id)
  const drawnHitIds = limit === null ? hitIds : hitIds.slice(0, limit)
  const hits = graphNotesById(db, drawnHitIds)
  const hitsOmitted = hitIds.length - hits.length

  const neighborIds = new Set()
  let edgesScanned = 0
  if (expand && drawnHitIds.length > 0) {
    const members = new Set(hitIds)
    const serialized = JSON.stringify(drawnHitIds)
    const rows = db.prepare(
      `SELECT from_note, to_note FROM graph_edges
        WHERE from_note IN (SELECT value FROM json_each(?)) OR to_note IN (SELECT value FROM json_each(?))`,
    ).iterate(serialized, serialized)
    for (const { from_note, to_note } of rows) {
      edgesScanned += 1
      if (!members.has(from_note)) neighborIds.add(from_note)
      if (!members.has(to_note)) neighborIds.add(to_note)
    }
  }
  const neighborBudget = limit === null
    ? GRAPH_NEIGHBOR_MAX_NODES
    : Math.min(limit - hits.length, GRAPH_NEIGHBOR_MAX_NODES)
  const neighbors = graphNotesById(db, [...neighborIds].sort().slice(0, neighborBudget))
  const neighborsOmitted = neighborIds.size - neighbors.length
  const total = hitIds.length + neighborIds.size
  const drawn = hits.length + neighbors.length
  const truncated = hitsOmitted > 0 || neighborsOmitted > 0
  const reason = !truncated ? 'none'
    : limit !== null && hits.length === limit ? 'cap-full-by-hits' : 'neighbor-budget'
  const summary = expand
    ? `命中 ${hits.length} 张 + 一跳邻居 ${neighbors.length} 张（候选 ${neighborIds.size} 张）。`
    : `${scope.kind === GRAPH_SCOPES.MATERIAL ? '当前资料' : '全部笔记'}共 ${total} 张，画了 ${drawn} 张。`
  return {
    scope,
    availableRoots,
    notes: [
      ...hits.map((note) => ({ ...note, role: 'hit' })),
      ...neighbors.map((note) => ({ ...note, role: 'neighbor', ...(byRoots ? { outsideScope: true } : {}) })),
    ],
    hits,
    hitCount: hits.length,
    hitsTotal: hitIds.length,
    hitsOmitted,
    neighborCount: neighbors.length,
    neighborCandidates: neighborIds.size,
    neighborsOmitted,
    total,
    drawn,
    omitted: total - drawn,
    limit,
    expansion: {
      maxEdges: GRAPH_NEIGHBOR_MAX_EDGES,
      maxNodes: GRAPH_NEIGHBOR_MAX_NODES,
      edgesScanned,
      edgesTruncated: false,
      truncated,
      reason,
      note: summary,
    },
  }
}

/**
 * 一次检索：**返回多少就说多少**（t67）。
 *
 * 条件全部下沉到 SQL（`noteFilters()` 拼 WHERE），所以「第 1500 张里的词」也能命中——
 * 不再先取最近 N 张再在内存里筛。命中总数用同一条 WHERE 单独 COUNT，因此
 * `total` 与 `returned` 永远指的是同一批数据。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ query?: string, tag?: string, sourceMaterialId?: string, limit?: number }} [options]
 * @returns {{
 *   notes: object[], total: number, returned: number, limit: number,
 *   truncated: boolean, note: string,
 * }}
 */
export function searchNotes(db, options = {}) {
  const { where, values } = noteFilters(options, db)
  const limit = clampLimit(options.limit)
  const total = countNotes(db, options)
  const sql = `SELECT n.*, r.stability, r.difficulty, r.due, r.preset, r.last_grade, r.reviews, r.lapses, r.params_version
                 FROM notes n LEFT JOIN review_state r ON r.note_id = n.id
                ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}
                ORDER BY n.updated_at DESC, n.id DESC
                LIMIT ?`
  const notes = total === 0 ? [] : db.prepare(sql).all(...values, limit).map((row) => projectNote(row, db))
  const truncated = notes.length < total
  return {
    notes,
    total,
    returned: notes.length,
    limit,
    truncated,
    note: truncated
      ? `共 ${total} 张，显示 ${notes.length} 张（上限 ${limit}；要更多就把 limit 调大）`
      : `共 ${total} 张，全部显示`,
  }
}

/**
 * 只要数组的老签名（很多调用方按数组用）。要读数就调 {@link searchNotes}。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} [options]
 * @returns {object[]}
 */
export function findNotes(db, options = {}) {
  return searchNotes(db, options).notes
}

/**
 * Notes whose review is due, soonest first.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ now?: string, limit?: number }} [options]
 * @returns {object[]}
 */
export function listDueNotes(db, options = {}) {
  const now = options.now ?? new Date().toISOString()
  const limit = clampLimit(options.limit)
  return db
    .prepare(
      `SELECT n.*, r.stability, r.difficulty, r.due, r.preset, r.last_grade, r.reviews, r.lapses, r.params_version
         FROM notes n JOIN review_state r ON r.note_id = n.id
        WHERE r.due IS NOT NULL AND r.due <= ?
        ORDER BY r.due ASC
        LIMIT ?`,
    )
    .all(now, limit)
    .map((row) => projectNote(row, db))
}

/**
 * One tag plus how many notes carry it, for the tag index.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ tag: string, notes: number }[]}
 */
export function listTags(db) {
  const counts = new Map()
  for (const row of db.prepare('SELECT tags FROM notes').all()) {
    for (const tag of parseJsonArray(row.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([tag, notes]) => ({ tag, notes }))
    .sort((a, b) => b.notes - a.notes || a.tag.localeCompare(b.tag))
}

/**
 * @param {unknown} limit
 * @returns {number}
 */
function clampLimit(limit) {
  const number = Number(limit)
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_FIND_LIMIT
  return Math.min(Math.trunc(number), MAX_FIND_LIMIT)
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeLike(value) {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`)
}
