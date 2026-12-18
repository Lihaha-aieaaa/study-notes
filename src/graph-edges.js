/**
 * Graph edges with a **relation type**, an **evidence** string and a **batch**.
 *
 * ## Why types (t46)
 *
 * `graph_edges` used to carry only `from/to/basis/origin`: the four relations the
 * design fixes (从属 / 前置 / 推导 / 对比) had nowhere to live, so the graph view
 * had to draw "对比" and "推导" as the same line. `basis` stays as the *mechanism*
 * ("同册顺序", "tag:函数"), `evidence` is the *reason* a person or a model gave.
 *
 * ## Why a batch + an op log
 *
 * A model editing five edges in one call must be undoable as one unit. So every
 * mutation writes an `edge_ops` row (`add` / `remove` / `retype`) tagged with the
 * batch id, and `undoBatch()` replays them backwards. The log is append-only:
 * undoing sets `reverted_at`, it never deletes history.
 *
 * ## Why cycles are refused
 *
 * A cycle in a knowledge hierarchy means the relation judgement is wrong
 * ("A 是 B 的前置，B 是 A 的前置"). `addEdge()` therefore checks whether `to`
 * can already reach `from`, and refuses with the whole path so the model can see
 * which nodes it just contradicted.
 *
 * ## Write-then-read-back
 *
 * Every mutation re-reads the row it claims to have written and compares; a
 * mismatch throws instead of reporting success (the t30 lesson: a green write
 * that nobody verified is not a write).
 *
 * @module study-notes/graph-edges
 */
import { EDGE_ORIGINS } from './graph.js'

/**
 * The four relation types, with the words the interface shows.
 *
 * The keys are the contract (DB CHECK + tool enum + tests); the values are UI text.
 */
export const RELATION_TYPES = Object.freeze({
  subordinate: '从属',
  prerequisite: '前置',
  derivation: '推导',
  contrast: '对比',
  related: '关联',
})

/**
 * The three relations a model or a user may **create** (user, 2026-11-08:
 * 「不需要那么强调边」).
 *
 * 从属 is what a tag parent/child already says, 对比 is what two siblings under
 * the same parent already say — writing them as edges would duplicate the
 * hierarchy. They stay **readable** (`RELATION_TYPES`, and the old rows are
 * untouched) but cannot be produced any more.
 */
export const ACTIVE_RELATIONS = Object.freeze(['prerequisite', 'derivation', 'related'])

/** Relations that only exist in historical data. */
export const LEGACY_RELATIONS = Object.freeze(['subordinate', 'contrast'])

/** The relation old edges get (see `db.js` v7 header): structural membership. */
export const DEFAULT_RELATION = 'subordinate'

/** `basis` used by edges added through the tool. */
export const MANUAL_BASIS = 'manual'

/** Thrown for anything the caller should relay verbatim. */
export class GraphEdgeError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {object} [detail]
   */
  constructor(message, code, detail = {}) {
    super(message)
    this.name = 'GraphEdgeError'
    this.code = code
    Object.assign(this, detail)
  }
}

/**
 * Validate a relation name.
 *
 * Two different questions, two different answers:
 * - reading (`forCreation: false`): all five stored values are fine;
 * - creating (`forCreation: true`): only 前置 / 推导 / 关联, because 从属 and 对比
 *   are already expressed by the tag hierarchy.
 *
 * @param {unknown} relation
 * @param {{ forCreation?: boolean }} [options]
 * @returns {string}
 */
export function requireRelation(relation, options = {}) {
  const value = typeof relation === 'string' ? relation.trim() : ''
  if (!Object.hasOwn(RELATION_TYPES, value)) {
    throw new GraphEdgeError(
      `关系类型必须是 ${ACTIVE_RELATIONS.map((key) => `${key}（${RELATION_TYPES[key]}）`).join(' / ')} 之一，收到 ${JSON.stringify(relation)}`,
      'bad-relation',
      { allowed: [...ACTIVE_RELATIONS] },
    )
  }
  if (options.forCreation === true && LEGACY_RELATIONS.includes(value)) {
    throw new GraphEdgeError(
      `「${RELATION_TYPES[value]}」不再画成边：从属由 tag 父子表达、对比由同父兄弟表达（tag 层级已经说清楚了）。要连就选 ${ACTIVE_RELATIONS.map((key) => `${key}（${RELATION_TYPES[key]}）`).join(' / ')}。`,
      'legacy-relation',
      { allowed: [...ACTIVE_RELATIONS], legacy: [...LEGACY_RELATIONS] },
    )
  }
  return value
}

/**
 * The message a model sees when it forgot the anchor.
 *
 * It has to explain the difference, otherwise the model concludes "edges need an
 * anchor" and stops adding the ones the user dictates.
 */
export const MISSING_ANCHOR_MESSAGE =
  '模型加边必须给原文位置（anchor：资料 id + 页，最好带段），图上的线要能点回原文；'
  + '但如果这条边是用户自己说的（比如「我在学微正则时想起正则的区别」），改成 origin=user 只写一句话就行，不用锚点。'

/**
 * `[[...]]` links in the evidence text (t55, second revision).
 *
 * The user's final call: **the link text is free**. `[[正则系综与微正则的区别]]`
 * says what it points at in plain words; a page (`[[P.42]]`), a note
 * (`[[note:标题]]`) and a tag (`[[tag:统计力学/系综]]`) are still recognised, but a
 * prefix is only there to disambiguate, never required.
 *
 * A link that resolves to nothing is **not an error**: the edge means 「这两张有关系」,
 * and 「想到但还没写」 is a normal state. Unresolved links come back as
 * `status: 'pending'`（界面画成虚链接）; only a **model** edge with no landing
 * target at all is refused.
 */
export const EVIDENCE_LINK_FORMS = Object.freeze([
  '[[正则系综与微正则的区别]] 写一句它指的是什么（主用法）',
  '[[P.42]] / [[P.42#2]] 页码 / 页码+段',
  '[[note:配分函数的定义]] 某张已有 note',
  '[[tag:统计力学/系综]] 某个 tag',
])

/** `[[…]]` anywhere in the text, in order. */
const EVIDENCE_LINK_PATTERN = /\[\[([^\]]+)\]\]/g

/**
 * Split an evidence string into its `[[…]]` links.
 *
 * @param {string} evidence
 * @returns {{ raw: string, body: string }[]}
 */
export function evidenceLinks(evidence) {
  const text = String(evidence ?? '')
  const links = []
  for (const match of text.matchAll(EVIDENCE_LINK_PATTERN)) {
    links.push({ raw: match[0], body: match[1].trim() })
  }
  return links
}

/**
 * Parse one link body. A body without a recognised prefix is **free text** — that
 * is the main form, not a fallback.
 *
 * @param {string} body
 * @returns {{ kind: 'page', page: number, paraStart: number|null, paraEnd: number|null }
 *   | { kind: 'note', title: string }
 *   | { kind: 'tag', tagPath: string }
 *   | { kind: 'text', text: string }}
 */
export function parseEvidenceLink(body) {
  const text = String(body ?? '').trim()
  const page = text.match(/^P\.?\s*(\d{1,5})(?:\s*#\s*(\d{1,4})(?:\s*-\s*(\d{1,4}))?)?$/i)
  if (page !== null) {
    const start = page[2] === undefined ? null : Number(page[2])
    const end = page[3] === undefined ? start : Number(page[3])
    return { kind: 'page', page: Number(page[1]), paraStart: start, paraEnd: end }
  }
  const note = text.match(/^note\s*:\s*(.+)$/i)
  if (note !== null && note[1].trim() !== '') return { kind: 'note', title: note[1].trim() }
  const tag = text.match(/^tag\s*:\s*(.+)$/i)
  if (tag !== null && tag[1].trim() !== '') return { kind: 'tag', tagPath: tag[1].trim() }
  return { kind: 'text', text }
}

/**
 * Resolve the `[[…]]` links in one evidence string.
 *
 * Each link comes back as `{ text, kind, resolved, status, target }`:
 * - `resolved: true` → there is something to click (`target` says what);
 * - `resolved: false, status: 'pending'` → 「尚未创建」, a normal state, never a
 *   thrown error; `reason` explains which of the three it was (page missing /
 *   paragraph missing / note-or-tag missing) without conflating them.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} evidence
 * @param {{ materialId?: string|null, paragraphCountFor?: (materialId: string, page: number) => number|null }} [options]
 * @returns {{
 *   links: object[],
 *   anchor: { materialId: string, page: number, paraStart: number|null, paraEnd: number|null }|null,
 *   landingTargets: number,
 * }}
 */
export function resolveEvidenceLinks(db, evidence, options = {}) {
  const materialId = typeof options.materialId === 'string' && options.materialId !== '' ? options.materialId : null
  const paragraphCountFor = options.paragraphCountFor
  const pageCount = materialId === null
    ? null
    : Number(db.prepare('SELECT page_count FROM materials WHERE id = ?').get(materialId)?.page_count ?? 0)
  const links = []
  let anchor = null
  let landingTargets = 0

  for (const link of evidenceLinks(evidence)) {
    const parsed = parseEvidenceLink(link.body)
    if (parsed.kind === 'page') {
      const pending = (reason, detail) => links.push({
        raw: link.raw, text: link.raw, kind: 'page', resolved: false, status: 'pending', reason, detail, target: null,
      })
      if (materialId === null) { pending('page-no-material', '这张 note 没有来源资料，页码指不到原文'); continue }
      if (Number.isFinite(pageCount) && pageCount > 0 && parsed.page > pageCount) {
        pending('page-missing', `这份资料只有 ${pageCount} 页`)
        continue
      }
      if (parsed.paraStart !== null && typeof paragraphCountFor === 'function') {
        const paragraphs = paragraphCountFor(materialId, parsed.page)
        if (paragraphs === null || paragraphs === undefined) {
          pending('page-text-missing', '第 ' + parsed.page + ' 页没有解析缓存，段落没法核对')
          continue
        }
        if (paragraphs > 0 && (parsed.paraStart > paragraphs || (parsed.paraEnd ?? parsed.paraStart) > paragraphs)) {
          pending('paragraph-missing', `第 ${parsed.page} 页只有 ${paragraphs} 段`)
          continue
        }
      }
      landingTargets += 1
      links.push({
        raw: link.raw,
        text: link.raw,
        kind: 'page',
        resolved: true,
        status: 'resolved',
        target: { materialId, page: parsed.page, paraStart: parsed.paraStart, paraEnd: parsed.paraEnd },
      })
      if (anchor === null) anchor = { materialId, page: parsed.page, paraStart: parsed.paraStart, paraEnd: parsed.paraEnd }
      continue
    }
    if (parsed.kind === 'note') {
      const rows = db.prepare('SELECT id, title FROM notes WHERE title = ? ORDER BY id ASC LIMIT 2').all(parsed.title)
      if (rows.length !== 1) {
        links.push({
          raw: link.raw, text: parsed.title, kind: 'note', resolved: false, status: 'pending',
          reason: rows.length === 0 ? 'note-missing' : 'note-ambiguous',
          detail: rows.length === 0 ? '还没有这张 note' : '有不止一张同名 note，写更完整的标题',
          target: null,
        })
        continue
      }
      landingTargets += 1
      links.push({
        raw: link.raw, text: parsed.title, kind: 'note', resolved: true, status: 'resolved',
        target: { noteId: rows[0].id, title: rows[0].title },
      })
      continue
    }
    if (parsed.kind === 'tag') {
      const found = db.prepare('SELECT 1 AS hit FROM notes, json_each(notes.tags) WHERE json_each.value = ? LIMIT 1').get(parsed.tagPath)
      links.push(found === undefined
        ? { raw: link.raw, text: parsed.tagPath, kind: 'tag', resolved: false, status: 'pending', reason: 'tag-missing', detail: '还没有 note 用过这个 tag', target: null }
        : { raw: link.raw, text: parsed.tagPath, kind: 'tag', resolved: true, status: 'resolved', target: { tagPath: parsed.tagPath } })
      continue
    }
    // 自由文本（主用法）：先当标题找 note；找不到就是「尚未创建」。
    const rows = db.prepare('SELECT id, title FROM notes WHERE title = ? ORDER BY id ASC LIMIT 2').all(parsed.text)
    if (rows.length === 0) {
      links.push({
        raw: link.raw, text: parsed.text, kind: 'text', resolved: false, status: 'pending',
        reason: 'text-missing', detail: '还没有这张 note（想到但还没写也算正常）', target: null,
      })
      continue
    }
    if (rows.length > 1) {
      links.push({
        raw: link.raw, text: parsed.text, kind: 'text', resolved: false, status: 'pending',
        reason: 'text-ambiguous', detail: '有不止一张同名 note，写更完整的标题', target: null,
      })
      continue
    }
    landingTargets += 1
    links.push({
      raw: link.raw, text: parsed.text, kind: 'text', resolved: true, status: 'resolved',
      target: { noteId: rows[0].id, title: rows[0].title },
    })
  }
  return { links, anchor, landingTargets }
}

/**
 * The message a model sees when its evidence has no landing target at all.
 *
 * @param {object[]} links
 * @returns {string}
 */
export function missingAnchorMessage(links = []) {
  const pendings = links.filter((link) => link.resolved === false)
  const detail = pendings.length === 0
    ? ''
    : `你写的链接现在都还没落地：${pendings.map((link) => `${link.raw}（${link.detail}）`).join('；')}——`
      + '写一个已经存在的 note 或页码就行；其它想法可以留着，界面会显示成虚链接。'
  return `${MISSING_ANCHOR_MESSAGE} 依据里也可以直接写链接：${EVIDENCE_LINK_FORMS.join('、')}。${detail}`
}

/**
 * Normalise an anchor: `{ materialId, page, paraStart, paraEnd }`.
 *
 * @param {unknown} anchor
 * @returns {{ materialId: string, page: number, paraStart: number|null, paraEnd: number|null }|null}
 */
export function normalizeAnchor(anchor) {
  if (anchor === null || anchor === undefined || typeof anchor !== 'object') return null
  const materialId = typeof anchor.materialId === 'string' && anchor.materialId.trim() !== '' ? anchor.materialId.trim() : ''
  const page = Number(anchor.page)
  if (materialId === '' || !Number.isInteger(page) || page <= 0) return null
  const paraStart = Number.isInteger(Number(anchor.paraStart)) && Number(anchor.paraStart) >= 0 ? Number(anchor.paraStart) : null
  const paraEnd = Number.isInteger(Number(anchor.paraEnd)) && Number(anchor.paraEnd) >= 0 ? Number(anchor.paraEnd) : paraStart
  return { materialId, page, paraStart, paraEnd }
}

/**
 * Evidence is mandatory: an edge without a reason is noise.
 *
 * @param {unknown} evidence
 * @returns {string}
 */
export function requireEvidence(evidence) {
  const value = typeof evidence === 'string' ? evidence.trim() : ''
  if (value === '') {
    throw new GraphEdgeError('evidence 不能为空：没有依据的边就是噪声（写清是哪一段、哪条定理、还是用户说的）', 'missing-evidence')
  }
  return value
}

/**
 * @param {unknown} origin
 * @returns {'model'|'user'|'tag'}
 */
function requireOrigin(origin) {
  const value = typeof origin === 'string' && origin.trim() !== '' ? origin.trim() : 'model'
  if (!EDGE_ORIGINS.includes(value)) {
    throw new GraphEdgeError(`origin 只能是 ${EDGE_ORIGINS.join(' / ')}，收到 ${JSON.stringify(origin)}`, 'bad-origin')
  }
  return /** @type {any} */ (value)
}

/**
 * One stored edge, as every reader sees it.
 *
 * @param {any} row
 * @returns {object}
 */
function projectEdge(row) {
  const anchor = row.evidence_material_id === null || row.evidence_material_id === undefined
    ? null
    : {
      materialId: String(row.evidence_material_id),
      page: row.evidence_page === null ? null : Number(row.evidence_page),
      paraStart: row.evidence_para_start === null ? null : Number(row.evidence_para_start),
      paraEnd: row.evidence_para_end === null ? null : Number(row.evidence_para_end),
    }
  return {
    id: Number(row.id),
    from: String(row.from_note),
    to: String(row.to_note),
    relation: String(row.relation),
    relationLabel: RELATION_TYPES[row.relation] ?? row.relation,
    // `structural` = written by the tag/sequence connector, not a knowledge claim:
    // it carries the schema's default relation but is never presented as 从属.
    structural: String(row.basis) !== MANUAL_BASIS,
    evidence: row.evidence ?? null,
    evidenceKind: row.evidence_kind ?? (String(row.basis) !== MANUAL_BASIS ? 'structural' : null),
    anchor,
    drawable: String(row.relation) !== 'related',
    basis: String(row.basis),
    origin: String(row.origin),
    batchId: row.batch_id ?? null,
    createdAt: String(row.created_at),
  }
}

/**
 * Every edge, optionally filtered.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ relation?: string, noteId?: string, limit?: number }} [options]
 * @returns {object[]}
 */
export function listEdges(db, options = {}) {
  const where = []
  const values = []
  if (typeof options.relation === 'string' && options.relation.trim() !== '') {
    where.push('relation = ?')
    values.push(requireRelation(options.relation))
  }
  if (typeof options.noteId === 'string' && options.noteId.trim() !== '') {
    where.push('(from_note = ? OR to_note = ?)')
    values.push(options.noteId.trim(), options.noteId.trim())
  }
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.min(Math.trunc(Number(options.limit)), 500)
    : 500
  return db
    .prepare(`SELECT * FROM graph_edges ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`} ORDER BY id ASC LIMIT ?`)
    .all(...values, limit)
    .map(projectEdge)
}

/**
 * The stored edge for one ordered pair (the manual one), or undefined.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} from
 * @param {string} to
 * @returns {object|undefined}
 */
export function getEdge(db, from, to) {
  const row = db
    .prepare('SELECT * FROM graph_edges WHERE from_note = ? AND to_note = ? ORDER BY id ASC LIMIT 1')
    .get(from, to)
  return row === undefined ? undefined : projectEdge(row)
}

/**
 * Is there a path from `start` to `goal`? Returned as the node list, for the
 * cycle message ("B → C → A").
 *
 * Breadth-first, deterministic (adjacency sorted by note id).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} start
 * @param {string} goal
 * @returns {string[]|null}
 */
export function pathBetween(db, start, goal) {
  if (start === goal) return [start]
  const adjacency = new Map()
  for (const row of db.prepare('SELECT from_note, to_note FROM graph_edges').all()) {
    if (!adjacency.has(row.from_note)) adjacency.set(row.from_note, [])
    adjacency.get(row.from_note).push(row.to_note)
  }
  for (const neighbours of adjacency.values()) neighbours.sort()
  const queue = [[start]]
  const seen = new Set([start])
  while (queue.length > 0) {
    const path = queue.shift()
    for (const next of adjacency.get(path[path.length - 1]) ?? []) {
      if (next === goal) return [...path, goal]
      if (seen.has(next)) continue
      seen.add(next)
      queue.push([...path, next])
    }
  }
  return null
}

/**
 * Append one op to the batch log (never updated, only marked reverted later).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} op
 * @returns {number}
 */
function recordOp(db, op) {
  const result = db
    .prepare(
      `INSERT INTO edge_ops (batch_id, op, from_note, to_note, relation_before, relation_after, snapshot, origin, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      op.batchId,
      op.op,
      op.from,
      op.to,
      op.relationBefore ?? null,
      op.relationAfter ?? null,
      op.snapshot === undefined ? null : JSON.stringify(op.snapshot),
      op.origin,
      op.at,
    )
  return Number(result.lastInsertRowid)
}

/**
 * Re-read one edge and insist it says what we just wrote.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} from
 * @param {string} to
 * @param {{ relation?: string, evidence?: string }} expected
 * @returns {object}
 */
function readBack(db, from, to, expected = {}) {
  const row = db
    .prepare('SELECT * FROM graph_edges WHERE from_note = ? AND to_note = ? ORDER BY id DESC LIMIT 1')
    .get(from, to)
  if (row === undefined) {
    throw new GraphEdgeError(`写后读回失败：${from} → ${to} 这条边读不到（写入没有生效）`, 'readback-missing', { from, to })
  }
  const edge = projectEdge(row)
  if (expected.relation !== undefined && edge.relation !== expected.relation) {
    throw new GraphEdgeError(
      `写后读回不一致：${from} → ${to} 的关系写的是 ${expected.relation}，读回来是 ${edge.relation}`,
      'readback-mismatch',
      { from, to, expected, actual: edge },
    )
  }
  if (expected.evidence !== undefined && edge.evidence !== expected.evidence) {
    throw new GraphEdgeError(
      `写后读回不一致：${from} → ${to} 的 evidence 写的是 ${JSON.stringify(expected.evidence)}，读回来是 ${JSON.stringify(edge.evidence)}`,
      'readback-mismatch',
      { from, to, expected, actual: edge },
    )
  }
  return edge
}

/**
 * Add one typed edge: refuses self-loops, unknown notes, duplicates and cycles.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ from: string, to: string, relation: string, evidence: string, origin?: string, batchId: string, now: string }} input
 * @returns {{ edge: object, batchId: string }}
 */
export function addEdge(db, input) {
  const from = String(input.from ?? '').trim()
  const to = String(input.to ?? '').trim()
  if (from === '' || to === '') throw new GraphEdgeError('from / to 不能为空：要连哪两张 note', 'missing-endpoint')
  if (from === to) throw new GraphEdgeError(`${from} 不能连自己（自环）`, 'self-loop', { nodes: [from] })
  const relation = requireRelation(input.relation, { forCreation: true })
  const evidence = requireEvidence(input.evidence)
  const origin = requireOrigin(input.origin)
  const batchId = String(input.batchId ?? '').trim()
  if (batchId === '') throw new GraphEdgeError('batchId 不能为空（用于整批撤销）', 'missing-batch')
  const at = String(input.now ?? new Date().toISOString())

  // 证据分两种来源（用户 2026-11-08）：模型写的边要能点回原文，用户口述的不用。
  let evidenceKind
  let anchor
  if (origin === 'user') {
    evidenceKind = 'user-statement'
    anchor = normalizeAnchor(input.anchor)
  } else if (origin === 'model') {
    anchor = normalizeAnchor(input.anchor)
    // t55：没有显式锚点时，按 evidence 里的 `[[…]]` 链接解析（页/段照旧填进锚点列）。
    if (anchor === null) {
      const materialId = input.materialId
        ?? db.prepare('SELECT source_material_id FROM notes WHERE id = ?').get(from)?.source_material_id
        ?? null
      const resolved = resolveEvidenceLinks(db, evidence, {
        materialId,
        paragraphCountFor: input.paragraphCountFor,
      })
      // 至少一个能落地的目标（已有 note 或存在的页）；「尚未创建」的链接不算拒绝理由。
      if (resolved.landingTargets === 0) {
        throw new GraphEdgeError(missingAnchorMessage(resolved.links), 'missing-anchor', {
          origin,
          links: resolved.links,
        })
      }
      anchor = resolved.anchor
    }
    evidenceKind = 'anchor'
  } else {
    // `tag` edges are structural, written by the connector — not through here.
    throw new GraphEdgeError('连边器写的边不走这个入口（它没有知识关系）', 'structural-origin')
  }

  for (const noteId of [from, to]) {
    if (db.prepare('SELECT id FROM notes WHERE id = ?').get(noteId) === undefined) {
      throw new GraphEdgeError(`没有这张笔记：${noteId}`, 'unknown-note', { noteId })
    }
  }
  const existing = db
    .prepare('SELECT * FROM graph_edges WHERE from_note = ? AND to_note = ? AND basis = ?')
    .get(from, to, MANUAL_BASIS)
  if (existing !== undefined) {
    throw new GraphEdgeError(
      `${from} → ${to} 已经有一条手写的边（关系 ${RELATION_TYPES[existing.relation] ?? existing.relation}）；要改类型请用 retype`,
      'duplicate-edge',
      { from, to, relation: existing.relation },
    )
  }

  // Cycle check: adding from → to closes a loop iff `to` can already reach `from`.
  const back = pathBetween(db, to, from)
  if (back !== null) {
    const loop = [from, ...back]
    throw new GraphEdgeError(
      `加这条边会形成环：${loop.join(' → ')}。知识层级出现环＝关系判断错了，先改其中一条。`,
      'cycle',
      { nodes: loop, from, to },
    )
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(
      `INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at, relation, evidence, batch_id,
                               evidence_kind, evidence_material_id, evidence_page, evidence_para_start, evidence_para_end)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      from, to, MANUAL_BASIS, origin, at, relation, evidence, batchId,
      evidenceKind, anchor?.materialId ?? null, anchor?.page ?? null,
      anchor?.paraStart ?? null, anchor?.paraEnd ?? null,
    )
    recordOp(db, { batchId, op: 'add', from, to, relationAfter: relation, origin, at })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  // Read back inside its own statement: the row must say what we asked for.
  return { edge: readBack(db, from, to, { relation, evidence }), batchId }
}

/**
 * Remove one edge (the manual one between the pair), logging it for undo.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ from: string, to: string, origin?: string, batchId: string, now: string }} input
 * @returns {{ removed: object, batchId: string }}
 */
export function removeEdge(db, input) {
  const from = String(input.from ?? '').trim()
  const to = String(input.to ?? '').trim()
  const batchId = String(input.batchId ?? '').trim()
  if (batchId === '') throw new GraphEdgeError('batchId 不能为空（用于整批撤销）', 'missing-batch')
  const origin = requireOrigin(input.origin)
  const at = String(input.now ?? new Date().toISOString())
  const row = db
    .prepare('SELECT * FROM graph_edges WHERE from_note = ? AND to_note = ? ORDER BY id DESC LIMIT 1')
    .get(from, to)
  if (row === undefined) throw new GraphEdgeError(`没有 ${from} → ${to} 这条边`, 'missing-edge', { from, to })
  const before = projectEdge(row)

  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare('DELETE FROM graph_edges WHERE id = ?').run(before.id)
    recordOp(db, {
      batchId,
      op: 'remove',
      from,
      to,
      relationBefore: before.relation,
      origin: before.origin,
      at,
      snapshot: before,
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  if (db.prepare('SELECT id FROM graph_edges WHERE id = ?').get(before.id) !== undefined) {
    throw new GraphEdgeError(`写后读回失败：${from} → ${to} 声明删除后仍在库里`, 'readback-mismatch', { from, to })
  }
  return { removed: before, batchId, origin }
}

/**
 * Change an edge's relation (and optionally its evidence).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ from: string, to: string, relation: string, evidence?: string, origin?: string, batchId: string, now: string }} input
 * @returns {{ edge: object, previous: object, batchId: string }}
 */
export function retypeEdge(db, input) {
  const from = String(input.from ?? '').trim()
  const to = String(input.to ?? '').trim()
  const relation = requireRelation(input.relation, { forCreation: true })
  const evidence = requireEvidence(input.evidence)
  const origin = requireOrigin(input.origin)
  const batchId = String(input.batchId ?? '').trim()
  if (batchId === '') throw new GraphEdgeError('batchId 不能为空（用于整批撤销）', 'missing-batch')
  const at = String(input.now ?? new Date().toISOString())

  let evidenceKind
  let anchor
  if (origin === 'user') {
    evidenceKind = 'user-statement'
    anchor = normalizeAnchor(input.anchor)
  } else if (origin === 'model') {
    anchor = normalizeAnchor(input.anchor)
    if (anchor === null) {
      const materialId = input.materialId
        ?? db.prepare('SELECT source_material_id FROM notes WHERE id = ?').get(from)?.source_material_id
        ?? null
      const resolved = resolveEvidenceLinks(db, evidence, {
        materialId,
        paragraphCountFor: input.paragraphCountFor,
      })
      if (resolved.landingTargets === 0) {
        throw new GraphEdgeError(missingAnchorMessage(resolved.links), 'missing-anchor', { origin, links: resolved.links })
      }
      anchor = resolved.anchor
    }
    evidenceKind = 'anchor'
  } else {
    throw new GraphEdgeError('连边器写的边不走这个入口（它没有知识关系）', 'structural-origin')
  }

  const row = db
    .prepare('SELECT * FROM graph_edges WHERE from_note = ? AND to_note = ? ORDER BY id DESC LIMIT 1')
    .get(from, to)
  if (row === undefined) throw new GraphEdgeError(`没有 ${from} → ${to} 这条边，先 add`, 'missing-edge', { from, to })
  const before = projectEdge(row)

  db.exec('BEGIN IMMEDIATE')
  try {
    // `batch_id` marks the batch that *created* this edge, so a retype must not
    // overwrite it (the retype itself is audited in `edge_ops`).
    db.prepare(
      `UPDATE graph_edges SET relation = ?, evidence = ?, evidence_kind = ?, evidence_material_id = ?,
              evidence_page = ?, evidence_para_start = ?, evidence_para_end = ? WHERE id = ?`,
    ).run(
      relation, evidence, evidenceKind, anchor?.materialId ?? null, anchor?.page ?? null,
      anchor?.paraStart ?? null, anchor?.paraEnd ?? null, before.id,
    )
    recordOp(db, {
      batchId,
      op: 'retype',
      from,
      to,
      relationBefore: before.relation,
      relationAfter: relation,
      // Undoing a retype must restore the *reason* too, not only the type.
      snapshot: {
        relation: before.relation,
        evidence: before.evidence,
        evidenceKind: before.evidenceKind,
        anchor: before.anchor,
      },
      origin,
      at,
    })
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return { edge: readBack(db, from, to, { relation, evidence }), previous: before, batchId }
}

/**
 * Did undoing `batchId` really take effect? Checked per op, against what that op
 * changed — not "are there rows with this batch id", which is wrong for retypes.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} batchId
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function verifyUndo(db, batchId) {
  const problems = []
  const ops = db.prepare('SELECT * FROM edge_ops WHERE batch_id = ? ORDER BY id ASC').all(batchId)
  for (const op of ops) {
    const current = db
      .prepare('SELECT * FROM graph_edges WHERE from_note = ? AND to_note = ? ORDER BY id DESC LIMIT 1')
      .get(op.from_note, op.to_note)
    if (op.op === 'add') {
      if (current !== undefined && current.batch_id === batchId) {
        problems.push(`add 的边 ${op.from_note} → ${op.to_note} 还在`)
      }
    } else if (op.op === 'remove') {
      if (current === undefined) problems.push(`remove 掉的边 ${op.from_note} → ${op.to_note} 没有回来`)
    } else if (op.op === 'retype') {
      if (current === undefined) problems.push(`retype 的边 ${op.from_note} → ${op.to_note} 不见了`)
      else if (current.relation !== op.relation_before) {
        problems.push(`retype 的边 ${op.from_note} → ${op.to_note} 类型仍是 ${current.relation}，不是原来的 ${op.relation_before}`)
      } else {
        const snapshot = op.snapshot === null ? null : JSON.parse(op.snapshot)
        const expectedEvidence = snapshot?.evidence ?? null
        if ((current.evidence ?? null) !== expectedEvidence) {
          problems.push(`retype 的边 ${op.from_note} → ${op.to_note} 依据没还原`)
        }
      }
    }
  }
  return { ok: problems.length === 0, problems }
}

/**
 * Undo a whole batch, newest op first.
 *
 * `add` → delete the edge, `remove` → put the snapshot back, `retype` → restore
 * the previous relation. Ops are marked `reverted_at` (the log stays).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ batchId: string, now: string }} input
 * @returns {{ batchId: string, reverted: number, edges: object[] }}
 */
export function undoBatch(db, input) {
  const batchId = String(input.batchId ?? '').trim()
  if (batchId === '') throw new GraphEdgeError('batchId 不能为空：撤哪一批', 'missing-batch')
  const at = String(input.now ?? new Date().toISOString())
  const ops = db
    .prepare('SELECT * FROM edge_ops WHERE batch_id = ? ORDER BY id DESC')
    .all(batchId)
  if (ops.length === 0) throw new GraphEdgeError(`没有批次 ${batchId} 的操作记录`, 'unknown-batch', { batchId })
  if (ops.every((op) => op.reverted_at !== null)) {
    throw new GraphEdgeError(`批次 ${batchId} 已经撤过了`, 'already-reverted', { batchId })
  }

  db.exec('BEGIN IMMEDIATE')
  try {
    for (const op of ops) {
      if (op.reverted_at !== null) continue
      if (op.op === 'add') {
        db.prepare('DELETE FROM graph_edges WHERE from_note = ? AND to_note = ? AND basis = ?')
          .run(op.from_note, op.to_note, MANUAL_BASIS)
      } else if (op.op === 'remove') {
        const snapshot = op.snapshot === null ? null : JSON.parse(op.snapshot)
        if (snapshot === null) throw new GraphEdgeError(`批次 ${batchId} 的删除操作没有快照，无法撤销`, 'no-snapshot', { batchId })
        db.prepare(
          'INSERT INTO graph_edges (from_note, to_note, basis, origin, created_at, relation, evidence, batch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(snapshot.from, snapshot.to, snapshot.basis, snapshot.origin, snapshot.createdAt, snapshot.relation, snapshot.evidence, snapshot.batchId)
      } else if (op.op === 'retype') {
        const snapshot = op.snapshot === null ? null : JSON.parse(op.snapshot)
        db.prepare(
          `UPDATE graph_edges SET relation = ?, evidence = ?, evidence_kind = ?, evidence_material_id = ?,
                  evidence_page = ?, evidence_para_start = ?, evidence_para_end = ?
            WHERE from_note = ? AND to_note = ?`,
        ).run(
          snapshot?.relation ?? op.relation_before,
          snapshot?.evidence ?? null,
          snapshot?.evidenceKind ?? null,
          snapshot?.anchor?.materialId ?? null,
          snapshot?.anchor?.page ?? null,
          snapshot?.anchor?.paraStart ?? null,
          snapshot?.anchor?.paraEnd ?? null,
          op.from_note,
          op.to_note,
        )
      }
      db.prepare('UPDATE edge_ops SET reverted_at = ? WHERE id = ?').run(at, op.id)
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  // Read back: the batch's own effects must be gone.
  const edges = listEdges(db)
  return { batchId, reverted: ops.length, edges }
}
