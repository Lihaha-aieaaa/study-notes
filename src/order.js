/**
 * Reading order, decided by explicit positions — never by parsing the document.
 *
 * ## The decision this implements (user, 2026-11-08)
 *
 * "顺序靠标签，不靠解析文档结构." Three levels, all explicit, all editable:
 *
 *   1. between materials: one order slot per material (`materials.order_key`),
 *      picked up from the file name when the name states a position
 *      (`week3` / `Lecture 5` / `第3讲` / `2024-10-07`), left NULL otherwise;
 *   2. inside a material: page → paragraph start, which the note already
 *      carries from the selection anchor (`source_page`,
 *      `source_para_start`) — no chapter parsing anywhere;
 *   3. grouping by subject/theme tags, which is a different table and not this
 *      module's job.
 *
 * ## Why a column and not a tag
 *
 * The sort key has to be **numeric and nullable**, and "未定位" has to be
 * distinguishable from "the user set it to 0". A tag is free text (so `"10"`
 * sorts before `"9"`), it cannot be NULL, and it is a shared vocabulary across
 * notes — growing it by one entry per position would pollute it. So the slot is
 * columns on `materials` (schema v5), and `order_source` records whether the
 * number came from the path or from the user.
 *
 * ## What is deliberately absent
 *
 * No `第X章` / chapter detection, no table-of-contents parsing, no guessing a
 * position from a title. A name that does not state an order leaves the slot
 * empty and the material sorts **last**, flagged `未定位`. Drawing chapter
 * boundaries from a book's own table of contents is a possible later addition,
 * not a requirement here.
 *
 * ## The scale caveat (stated, not hidden)
 *
 * `week3` and `2024-10-07` are different scales: an index is a small ordinal, a
 * date is days since the Unix epoch (~20 000). Both are comparable numbers, so
 * sorting is deterministic, but mixing the two families in one list puts every
 * dated material after every indexed one. `order_kind` records the family, the
 * tool reports it, and the user can always set an explicit number to resolve
 * it. Nothing is silently normalised.
 *
 * @module study-notes/order
 */
import { canonicalMaterialId } from './db.js'
import { projectNote } from './notes.js'

/** Display label for a material whose position is unknown. */
export const UNPOSITIONED = '未定位'

/** Where a position came from. */
export const ORDER_SOURCE = Object.freeze({ PATH: 'path', USER: 'user' })

/** Which scale a position is on. */
export const ORDER_KIND = Object.freeze({ INDEX: 'index', DATE: 'date', MANUAL: 'manual' })

/** Milliseconds in one day, for the date → ordinal conversion. */
const DAY_MS = 24 * 60 * 60 * 1000

const CN_DIGITS = Object.freeze({ 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 })

/**
 * Chinese numerals up to 999 (the range a course position uses).
 *
 * @param {string} text e.g. `三`, `十`, `十二`, `二十三`, `一百`
 * @returns {number|null}
 */
export function parseChineseNumber(text) {
  const value = String(text ?? '').trim()
  if (value === '' || !/^[零一二两三四五六七八九十百]+$/.test(value)) return null
  if (/^[零一二两三四五六七八九]$/.test(value)) return CN_DIGITS[value]
  let total = 0
  let current = 0
  for (const char of value) {
    if (char === '百') {
      total += (current === 0 ? 1 : current) * 100
      current = 0
      continue
    }
    if (char === '十') {
      total += (current === 0 ? 1 : current) * 10
      current = 0
      continue
    }
    const digit = CN_DIGITS[char]
    if (digit === undefined) return null
    current = digit
  }
  return total + current
}

/**
 * One position match: the number, its scale, and the text it came from.
 *
 * Patterns are ordered: an explicit ordinal (`week 3`, `Lecture 5`, `第3讲`) is
 * the author's own statement of position, so it wins over a date, which is only
 * a chronological hint. `第X章`/`第X节`/`第X单元` are deliberately absent: the
 * user rejected deriving material order from document structure.
 */
const PATTERNS = Object.freeze([
  {
    kind: ORDER_KIND.INDEX,
    re: /(?:^|[^a-z0-9])(?:week|wk)\s*0*(\d{1,3})(?!\d)/i,
    build: (match) => ({ key: Number(match[1]), label: `week${Number(match[1])}` }),
  },
  {
    kind: ORDER_KIND.INDEX,
    re: /(?:^|[^a-z0-9])(?:lecture|lec|lesson)\s*0*(\d{1,3})(?!\d)/i,
    build: (match) => ({ key: Number(match[1]), label: `lecture ${Number(match[1])}` }),
  },
  {
    kind: ORDER_KIND.INDEX,
    re: /第\s*([0-9]{1,3}|[零一二两三四五六七八九十百]{1,4})\s*(?:周|讲|课|次)/,
    build: (match) => {
      const key = /^[0-9]+$/.test(match[1]) ? Number(match[1]) : parseChineseNumber(match[1])
      return key === null ? null : { key, label: match[0].trim() }
    },
  },
  {
    kind: ORDER_KIND.DATE,
    re: /(20\d{2})[-._/](\d{1,2})[-._/](\d{1,2})/,
    build: (match) => dateOrder(Number(match[1]), Number(match[2]), Number(match[3]), match[0]),
  },
  {
    kind: ORDER_KIND.DATE,
    re: /(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/,
    build: (match) => dateOrder(Number(match[1]), Number(match[2]), Number(match[3]), match[0]),
  },
])

/**
 * Turn a calendar date into an ordinal (days since 1970-01-01, UTC).
 *
 * @param {number} year
 * @param {number} month 1–12
 * @param {number} day 1–31
 * @param {string} label
 * @returns {{ key: number, label: string } | null} null when the date is not real.
 */
function dateOrder(year, month, day, label) {
  const stamp = Date.UTC(year, month - 1, day)
  const date = new Date(stamp)
  // Round-trip check: Date.UTC happily rolls 2024-02-31 into March.
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return { key: Math.floor(stamp / DAY_MS), label: label.trim() }
}

/**
 * Match a single string against the known position patterns.
 *
 * @param {string} text
 * @returns {{ key: number, label: string, kind: 'index'|'date' } | null}
 */
export function parseOrderToken(text) {
  const value = String(text ?? '')
  if (value === '') return null
  for (const pattern of PATTERNS) {
    const match = pattern.re.exec(value)
    if (match === null) continue
    const built = pattern.build(match)
    if (built === null) continue
    return { key: built.key, label: built.label, kind: pattern.kind }
  }
  return null
}

/**
 * Infer a position from a material's file name, then its directories.
 *
 * The file name wins; failing that the nearest ancestor directory that states a
 * position is used (`…/week3/slides.pdf`). A path that states nothing returns
 * `null` — the slot stays empty and the material sorts last. No guessing.
 *
 * @param {string} filePath Absolute or relative path.
 * @returns {{ key: number, label: string, kind: 'index'|'date', where: 'file'|'directory', segment: string } | null}
 */
export function inferOrderFromPath(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') return null
  const segments = filePath.split(/[\\/]+/).filter((segment) => segment !== '')
  if (segments.length === 0) return null
  const name = segments[segments.length - 1]
  const fromName = parseOrderToken(name)
  if (fromName !== null) return { ...fromName, where: 'file', segment: name }
  for (let index = segments.length - 2; index >= 0; index -= 1) {
    const segment = segments[index]
    const fromDirectory = parseOrderToken(segment)
    if (fromDirectory !== null) return { ...fromDirectory, where: 'directory', segment }
  }
  return null
}

/**
 * Parse a position the user stated (the tool's `order` argument).
 *
 * Accepts what a person would type: `第三周`, `week3`, `Lecture 5`, `第3讲`,
 * `2024-10-07`, or a bare number.
 *
 * @param {unknown} input
 * @returns {{ key: number, label: string, kind: 'index'|'date'|'manual' } | null}
 */
export function parseOrderValue(input) {
  if (typeof input === 'number') {
    return Number.isFinite(input) ? { key: input, label: String(input), kind: ORDER_KIND.MANUAL } : null
  }
  if (typeof input !== 'string') return null
  const value = input.trim()
  if (value === '') return null
  // `20241007` is a date, not an ordinal: eight digits starting with 20 are
  // read as YYYYMMDD before the bare-number branch claims them.
  if (/^20\d{6}$/.test(value)) {
    const asDate = parseOrderToken(value)
    if (asDate !== null) return asDate
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    return { key: Number(value), label: value, kind: ORDER_KIND.MANUAL }
  }
  return parseOrderToken(value)
}

/**
 * The public view of one material's position.
 *
 * `missing` is the flag the UI and the tool both use for 未定位; it is true only
 * when the slot is empty, never when the key happens to be 0.
 *
 * @param {{ order_key?: number|null, order_label?: string|null, order_kind?: string|null, order_source?: string|null, order_set_at?: string|null }} row
 * @returns {{ key: number|null, label: string, kind: string|null, source: string|null, missing: boolean, setAt: string|null }}
 */
export function materialOrderView(row) {
  const key = Number.isFinite(row?.order_key) ? Number(row.order_key) : null
  return {
    key,
    label: key === null ? UNPOSITIONED : (row.order_label ?? String(key)),
    kind: key === null ? null : (row.order_kind ?? null),
    source: key === null ? null : (row.order_source ?? null),
    missing: key === null,
    setAt: row?.order_set_at ?? null,
  }
}

/**
 * The sort key of a material row.
 *
 * @param {any} row
 * @returns {number|null}
 */
export function orderKeyOf(row) {
  return Number.isFinite(row?.order_key) ? Number(row.order_key) : null
}

/**
 * Comparator for materials: positioned first by key, then unpositioned.
 *
 * Equal keys (two materials both "week 3") fall back to title/path so the order
 * is deterministic instead of database-dependent.
 *
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
export function compareMaterials(a, b) {
  const left = orderKeyOf(a)
  const right = orderKeyOf(b)
  if (left === null && right === null) return tieBreak(a, b)
  if (left === null) return 1
  if (right === null) return -1
  if (left !== right) return left - right
  return tieBreak(a, b)
}

/**
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
function tieBreak(a, b) {
  const left = String(a?.title ?? a?.path ?? a?.id ?? '')
  const right = String(b?.title ?? b?.path ?? b?.id ?? '')
  return left.localeCompare(right, 'zh')
}

/**
 * Sort material rows by the reading order, without mutating the input.
 *
 * @param {any[]} rows
 * @returns {any[]}
 */
export function sortMaterials(rows) {
  return [...(rows ?? [])].sort(compareMaterials)
}

/**
 * Fill in one material's position from its path, **only when the slot is empty**.
 *
 * Called whenever a material is **read** ("读这份材料时就给"): the file name is
 * already in the row, so this costs one regex and no I/O.
 *
 * Once filled, a position stays with the registration, including when its
 * path changes. Recomputing on reads would undo swaps and manual ordering.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @param {{ now?: string }} [options]
 * @returns {any|undefined} The material row after the update (undefined when unknown).
 */
export function ensureMaterialOrder(db, id, options = {}) {
  const row = db.prepare('SELECT * FROM materials WHERE id = ?').get(id)
  if (row === undefined) return undefined
  // Filled already (by inference or by the user): leave it alone.
  if (orderKeyOf(row) !== null) return row

  const inferred = inferOrderFromPath(row.path)
  if (inferred === null) return row
  db.prepare(
    `UPDATE materials SET order_key = ?, order_label = ?, order_kind = ?, order_source = ?,
                          order_set_at = ?
      WHERE id = ?`,
  ).run(inferred.key, inferred.label, inferred.kind, ORDER_SOURCE.PATH, options.now ?? new Date().toISOString(), id)
  return db.prepare('SELECT * FROM materials WHERE id = ?').get(id)
}

/**
 * Run `ensureMaterialOrder` over a batch of rows.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {any[]} rows
 * @param {{ now?: string }} [options]
 * @returns {any[]} Fresh rows.
 */
export function ensureMaterialsOrder(db, rows, options = {}) {
  return (rows ?? []).map((row) => ensureMaterialOrder(db, row.id, options) ?? row)
}

/**
 * Every material in reading order, with the position view attached.
 *
 * Unpositioned materials come last, each flagged `order.missing`. A `position`
 * index (1-based) is added so a caller does not have to recompute it.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ now?: string, ensure?: boolean }} [options]
 * @returns {any[]}
 */
export function listMaterialsInOrder(db, options = {}) {
  const rows = db.prepare('SELECT * FROM materials').all()
  const ensured = options.ensure === false ? rows : ensureMaterialsOrder(db, rows, options)
  return sortMaterials(ensured).map((row, index) => ({
    ...row,
    position: index + 1,
    order: materialOrderView(row),
  }))
}

/**
 * The three-level sort key for one note: material order → page → paragraph.
 *
 * All three come from what the note already records; nothing is re-parsed.
 *
 * @param {any} note A projected note (`notes.readNote`).
 * @param {Map<string, any>} [materials] Optional id → material row map.
 * @returns {{ materialOrder: number|null, page: number|null, paraStart: number|null, positioned: boolean }}
 */
export function noteOrderKey(note, materials = new Map()) {
  const materialId = note?.source?.materialId ?? null
  const material = materialId === null ? undefined : materials.get(materialId)
  const materialOrder = material === undefined ? null : orderKeyOf(material)
  return {
    materialOrder,
    page: Number.isFinite(note?.source?.page) ? Number(note.source.page) : null,
    paraStart: Number.isFinite(note?.source?.paraStart) ? Number(note.source.paraStart) : null,
    positioned: materialOrder !== null,
  }
}

/**
 * Comparator for notes: material order → page → paragraph start.
 *
 * A note whose material has no position sorts after every positioned note; that
 * is the explicit 未定位 rule, not an accident of NULL handling in SQL.
 *
 * @param {{ order: { materialOrder: number|null, page: number|null, paraStart: number|null } }} a
 * @param {{ order: { materialOrder: number|null, page: number|null, paraStart: number|null } }} b
 * @returns {number}
 */
export function compareNoteOrder(a, b) {
  const leftMaterial = a.order.materialOrder
  const rightMaterial = b.order.materialOrder
  if (leftMaterial === null && rightMaterial !== null) return 1
  if (leftMaterial !== null && rightMaterial === null) return -1
  if (leftMaterial !== null && rightMaterial !== null && leftMaterial !== rightMaterial) {
    return leftMaterial - rightMaterial
  }
  const byPage = compareOptionalNumber(a.order.page, b.order.page)
  if (byPage !== 0) return byPage
  return compareOptionalNumber(a.order.paraStart, b.order.paraStart)
}

/**
 * Null sorts after any number (an unpaged note is not "page 0").
 *
 * @param {number|null} a
 * @param {number|null} b
 * @returns {number}
 */
function compareOptionalNumber(a, b) {
  if (a === null && b === null) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a - b
}

/**
 * Notes in reading order, each carrying its computed position.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ materialId?: string, limit?: number, now?: string }} [options]
 * @returns {any[]} Projected notes with an added `order` field.
 */
/**
 * 阅读顺序的一页：**显示多少就报多少**（t67）。
 *
 * 原来这个函数在最后 `slice(0, 500)`，500 张以上就静默截断——列表与图谱都走它，
 * 所以「库里 2000 张、界面只给 500」从来没人被告知。现在总数与返回数分开报，
 * `truncated` 说明有没有被 `limit` 挡住。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ materialId?: string, limit?: number, now?: string }} [options]
 * @returns {{ notes: object[], total: number, returned: number, limit: number, truncated: boolean, note: string }}
 */
export function readingOrderPage(db, options = {}) {
  const all = notesInReadingOrder(db, { ...options, limit: Number.MAX_SAFE_INTEGER })
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.min(Math.trunc(Number(options.limit)), 500)
    : 500
  const notes = all.slice(0, limit)
  const truncated = notes.length < all.length
  return {
    notes,
    total: all.length,
    returned: notes.length,
    limit,
    truncated,
    note: truncated
      ? `共 ${all.length} 张，显示 ${notes.length} 张（上限 ${limit}）`
      : `共 ${all.length} 张，全部显示`,
  }
}

/** 没给 limit 时的默认页大小（列表/图谱都够看，且不会再被夹到更小）。 */
export const DEFAULT_READING_LIMIT = 500

export function notesInReadingOrder(db, options = {}) {
  // A reading view is a read path, so it is also where an unpositioned
  // material gets its position from the file name ("读这份材料时就给").
  const materials = new Map(
    ensureMaterialsOrder(db, db.prepare('SELECT * FROM materials').all(), options).map((row) => [row.id, row]),
  )
  const where = []
  const values = []
  const materialId = typeof options.materialId === 'string' ? options.materialId.trim() : ''
  if (materialId !== '') {
    where.push(`(EXISTS (SELECT 1 FROM note_sources s WHERE s.note_id = n.id AND s.material_id = ?)
      OR (NOT EXISTS (SELECT 1 FROM note_sources s WHERE s.note_id = n.id) AND n.source_material_id = ?))`)
    const canonicalId = canonicalMaterialId(db, materialId)
    values.push(canonicalId, canonicalId)
  }
  // 显式给的 limit 就是上限，不再偷偷夹到 500（t67：500 及以上会静默截断）。
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.trunc(Number(options.limit))
    : DEFAULT_READING_LIMIT
  const rows = db
    .prepare(
      `SELECT n.*, r.stability, r.difficulty, r.due, r.preset, r.reviews, r.lapses
         FROM notes n LEFT JOIN review_state r ON r.note_id = n.id
        ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`}`,
    )
    .all(...values)

  const decorated = rows.map((row, index) => {
    const note = projectNote(row, db)
    return { note, index, order: noteOrderKey(note, materials) }
  })
  decorated.sort((a, b) => {
    const byKey = compareNoteOrder(a, b)
    if (byKey !== 0) return byKey
    // Stable within a tie: creation order, then id — never database order.
    const byCreated = String(a.note.createdAt).localeCompare(String(b.note.createdAt))
    return byCreated !== 0 ? byCreated : a.note.id.localeCompare(b.note.id)
  })
  return decorated.slice(0, limit).map((entry, index) => ({
    ...entry.note,
    order: {
      position: index + 1,
      materialOrder: entry.order.materialOrder,
      page: entry.order.page,
      paraStart: entry.order.paraStart,
      positioned: entry.order.positioned,
    },
  }))
}

/**
 * Set one material's position explicitly (the user's own statement).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @param {{ key: number, label: string, kind: string }} value From `parseOrderValue`.
 * @param {{ now?: string }} [options]
 * @returns {any} The row after the write (undefined-safe: caller resolves the id first).
 */
export function setMaterialOrder(db, id, value, options = {}) {
  db.prepare(
    `UPDATE materials SET order_key = ?, order_label = ?, order_kind = ?, order_source = ?,
                          order_set_at = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    value.key,
    value.label,
    value.kind,
    ORDER_SOURCE.USER,
    options.now ?? new Date().toISOString(),
    options.now ?? new Date().toISOString(),
    id,
  )
  return db.prepare('SELECT * FROM materials WHERE id = ?').get(id)
}

/**
 * Exchange the positions of two materials.
 *
 * Swapping the whole slot (key + label + kind + source) rather than only the
 * number keeps each position's provenance with it: a user-set "第三周" moves to
 * the other material as a user-set position, not as an inferred one.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} leftId
 * @param {string} rightId
 * @param {{ now?: string }} [options]
 * @returns {{ left: any, right: any }}
 */
export function swapMaterialOrder(db, leftId, rightId, options = {}) {
  const left = db.prepare('SELECT * FROM materials WHERE id = ?').get(leftId)
  const right = db.prepare('SELECT * FROM materials WHERE id = ?').get(rightId)
  if (left === undefined || right === undefined) {
    throw new Error('swapMaterialOrder: both materials must exist')
  }
  const now = options.now ?? new Date().toISOString()
  const write = db.prepare(
    `UPDATE materials SET order_key = ?, order_label = ?, order_kind = ?, order_source = ?,
                          order_set_at = ?, updated_at = ?
      WHERE id = ?`,
  )
  db.exec('BEGIN IMMEDIATE')
  try {
    write.run(right.order_key, right.order_label, right.order_kind, right.order_source, now, now, left.id)
    write.run(left.order_key, left.order_label, left.order_kind, left.order_source, now, now, right.id)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return {
    left: db.prepare('SELECT * FROM materials WHERE id = ?').get(leftId),
    right: db.prepare('SELECT * FROM materials WHERE id = ?').get(rightId),
  }
}
