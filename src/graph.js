/**
 * Graph edges between notes — the "连图谱" half of `study_pipeline_run`.
 *
 * What is deliberately *not* here: a graph view, a layout algorithm, a second
 * store. Edges live in the `graph_edges` table the design already fixed (§5),
 * with `origin` saying who made them. Two deterministic linkers exist today:
 *
 * - **sequence** — consecutive notes cut from the same book, so "下一段" is
 *   reachable. `origin: 'model'` (the machine drew it), `basis: 'sequence'`.
 * - **tag** — notes sharing a knowledge tag, but only inside small groups
 *   (≤ `maxGroup`), because all-to-all linking inside one 50-note tag produces
 *   1225 edges that tell a learner nothing. `origin: 'tag'`.
 *
 * Both are idempotent: `UNIQUE (from_note, to_note, basis)` plus
 * `INSERT OR IGNORE` means re-running the pipeline cannot duplicate an edge.
 *
 * @module study-notes/graph
 */
/** `graph_edges.origin` values the schema allows (design doc §5). */
export const EDGE_ORIGINS = Object.freeze(['tag', 'model', 'user'])

/** Tag groups bigger than this are not linked (they carry no relation). */
export const MAX_TAG_GROUP = 8

/**
 * 顺序连边器 — **已停用**（用户 2026-11-08：「边只留三类：前置 / 推导 / 关联」）。
 *
 * 顺序关系由**位置锚点**表达（资料 → 页 → 段，`notes` 上的 source_* 列），
 * 不需要在图上再写一遍：「这一张在那一张后面」是排版事实，不是知识判断。
 * 历史行保留不删（`graph_edges` 里已有的顺序边仍在，只是不再新增）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string[]} noteIds In reading order (kept for the signature/callers).
 * @param {{ now?: string, basis?: string }} [options]
 * @returns {{ created: number, basis: string, retired: true }}
 */
export function linkSequence(db, noteIds, options = {}) {
  void db
  void noteIds
  void options
  return { created: 0, basis: options.basis ?? 'sequence', retired: true }
}

/**
 * 同标签连边器 — **已停用**（同上）：同一个 tag 是**分组**，不是一条边。
 *
 * 分组由 tag 层级 / 分区表达（`graph-views.js` 的 region 与 `groupingView`），
 * 画成边只会把「同组」和「有关系」混成同一种线。这里仍然回报每个 tag 有
 * 多少张 note，供 pipeline 的读数使用（`linked` 恒为 false，表示没连）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ id: string, tags: string[] }[]} notes
 * @param {{ now?: string, maxGroup?: number }} [options]
 * @returns {{ created: number, groups: { tag: string, notes: number, linked: boolean }[], retired: true }}
 */
export function linkByTag(db, notes, options = {}) {
  void db
  void options
  const byTag = new Map()
  for (const note of notes ?? []) {
    for (const tag of note.tags ?? []) {
      if (!byTag.has(tag)) byTag.set(tag, [])
      byTag.get(tag).push(note.id)
    }
  }
  const groups = [...byTag.entries()].map(([tag, ids]) => ({
    tag,
    notes: new Set(ids).size,
    linked: false,
  }))
  return { created: 0, groups, retired: true }
}

/**
 * Every edge touching these notes, for callers that want to see what the
 * pipeline built without writing SQL of their own.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string[]} noteIds
 * @returns {object[]}
 */
export function edgesFor(db, noteIds) {
  if (noteIds.length === 0) return []
  const placeholders = noteIds.map(() => '?').join(', ')
  return db
    .prepare(
      `SELECT id, from_note, to_note, basis, origin, created_at
         FROM graph_edges
        WHERE from_note IN (${placeholders}) AND to_note IN (${placeholders})
        ORDER BY id ASC`,
    )
    .all(...noteIds, ...noteIds)
}
