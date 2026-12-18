/**
 * The graph endpoint: the notes as nodes, the `graph_edges` rows as edges.
 *
 * The panel's graph view is a *selection surface*, not a second store: it reads
 * the same `notes` rows the note list reads, and a click there only changes the
 * graph selection (`src/graph-selection.js`). No node is copied, no layout is
 * persisted.
 *
 *   GET /study-notes/graph → {
 *     ok, dimensions: [...], grouping: {...},
 *     defaultGroupBy: 'tag',                // 分区图默认按 tag 切；章节只是一个维度
 *     views: { tags, relations },            // 两个视图（章节图已删，章节=分区图的一个维度）
 *     nodes, edges,                          // 关系视图的扁平副本（兼容旧调用）
 *     materials, stats,
 *     scope, seeAll,                         // t44/t48：范围、图外多少、去列表
 *   }
 *
 * `?query=` is the L2 focus: the answer is **命中 + 一跳邻居** (t48), every node
 * carries `role: 'hit' | 'neighbor'`, the edges between the two pieces are kept,
 * and `scope.counts` reports 命中 / 邻居 / 合计 plus exactly what was cut by the
 * node cap and the neighbour budget.
 *
 * The three views are built here (`src/graph-views.js`) from the same rows the
 * note list reads plus the book outline parsed from the parse cache
 * (`src/outline.js`). Layout coordinates are computed server-side
 * (`src/graph-layout.js`), so the browser cannot invent a different position
 * for the same graph.
 *
 * @module study-notes/graph-route
 */
import { getMaterial, listMaterials } from './ingest/registry.js'
import { readCache } from './ingest/index.js'
import { buildOutline } from './outline.js'
import { buildGraphViews, groupingView } from './graph-views.js'
import { resolveEvidenceLinks } from './graph-edges.js'
import {
  GRAPH_GROUP_BY,
  GRAPH_NEIGHBOR_MAX_EDGES,
  GRAPH_NEIGHBOR_MAX_NODES,
  GRAPH_SCOPES,
  notesForGraph,
  tagInGraphRoots,
  parseGroupBy,
  DEFAULT_GROUP_BY,
} from './notes.js'
import { sendJson, sendMethodNotAllowed, splitUrl } from './http.js'

/** Same-origin path of the graph resource. */
export const GRAPH_PATH = '/study-notes/graph'

/**
 * @param {{
 *   db: import('node:sqlite').DatabaseSync,
 *   paths?: ReturnType<typeof import('./paths.js').layout>,
 * }} deps
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createGraphHandler(deps) {
  return async function handleGraph(req, res) {
    const { pathname, query } = splitUrl(req.url ?? '/')
    if (pathname !== GRAPH_PATH && pathname !== `${GRAPH_PATH}/`) {
      sendJson(res, 404, { ok: false, code: 'not-found' })
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD'])
      return
    }
    // The scope is read from the request on every call: switching material or
    // changing the search term must produce a fresh graph, never a cached one.
    let groupBy
    try {
      groupBy = parseGroupBy(query.get('groupBy') ?? '')
    } catch (error) {
      // 明确拒绝，并把合法值一起返回（界面照这个列表做选择器）。
      sendJson(res, 400, {
        ok: false,
        code: error.code ?? 'bad-group-by',
        message: error.message,
        allowed: error.allowed ?? [...GRAPH_GROUP_BY],
      })
      return
    }
    // t52: `?space=` picks one tag namespace to draw (a note hit by two tags in
    // the same space falls into 未分组 and is reported in `multiTagNotes`).
    sendJson(res, 200, graphPayload(deps.db, deps.paths, {
      materialId: query.get('materialId') ?? '',
      query: query.get('query') ?? query.get('q') ?? '',
      roots: query.has('roots[]') ? query.getAll('roots[]') : query.get('roots') ?? '',
      groupBy,
      space: query.get('space') ?? '',
    }))
  }
}

/**
 * Outlines are derived from the parse cache, so they are cheap after the first
 * read. Cache them in-process keyed by the material's parsed fingerprint: a
 * re-parse changes `parsed_at`, which invalidates the entry.
 *
 * @type {Map<string, any>}
 */
const OUTLINE_CACHE = new Map()

/**
 * Reuse existing parse results. The graph never opens the source PDF.
 * A missing cache falls back to chapter tags or the book itself.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof import('./paths.js').layout>} [paths]
 * @param {any[]} materials
 * @returns {Map<string, any>}
 */
export function outlineForMaterials(db, paths, materials) {
  const outlines = new Map()
  if (paths === undefined || paths === null) return outlines
  for (const material of materials) {
    if (material.status !== 'parsed' && material.status !== 'scanned') continue
    const sha = material.parsed_sha256
    if (typeof sha !== 'string' || sha === '') continue
    const key = `${paths.cacheDir}:${material.id}:${sha}:${material.parsed_at ?? ''}`
    if (OUTLINE_CACHE.has(key)) {
      outlines.set(material.id, OUTLINE_CACHE.get(key))
      continue
    }
    try {
      const parsed = readCache(paths.cacheDir, material.id, sha)
      if (parsed === null) continue
      const outline = buildOutline(parsed.pages, { materialId: material.id, title: material.title })
      OUTLINE_CACHE.set(key, outline)
      outlines.set(material.id, outline)
    } catch {
      // A corrupt cache must not prevent the graph from showing the notes.
      continue
    }
  }
  return outlines
}

/**
 * Build the payload once so the route and the tests read the same function.
 *
 * The graph draws **the current scope only** (`notesForGraph`): a sidebar with
 * hundreds of nodes is unreadable, so the answer says which slice it drew and how
 * many notes are outside it, plus where to see the rest as a list.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof import('./paths.js').layout>} [paths]
 * @param {{ materialId?: string, query?: string, limit?: number }} [request]
 * @returns {{ ok: true, defaultGroupBy: string, scope: object, seeAll: object, views: object, grouping: object, nodes: object[], edges: object[], materials: object[], stats: object }}
 */
export function graphPayload(db, paths, request = {}) {
  const result = notesForGraph(db, request, { limit: request.limit })
  const { scope, notes, total, drawn, omitted, limit } = result
  const materials = listMaterials(db)
  const materialsById = new Map(materials.map((material) => [material.id, material]))
  const materialOfNote = new Map(notes.map((note) => [note.id, note.source?.materialId ?? null]))
  const nodes = notes.map((note) => ({
    id: note.id,
    title: note.title,
    // t48: which kind of node this is. L2 (query scope) is 「命中 + 一跳邻居」,
    // so the two must be distinguishable without guessing from the colour.
    role: note.role ?? 'hit',
    isHit: (note.role ?? 'hit') === 'hit',
    isNeighbor: note.role === 'neighbor',
    ...(note.outsideScope === true ? { outsideScope: true } : {}),
    tags: note.tags,
    origin: note.origin,
    rev: note.rev ?? 1,
    page: note.source.page,
    images: note.images.length,
  }))
  const drawnIds = JSON.stringify(nodes.map((node) => node.id))
  // t51: only edges between drawn notes, each carrying its evidence and anchor so
  // the panel can jump back to the source. `related` edges are knowledge, not
  // structure, and stay out of the drawing by default.
  const allEdgesRaw = db
    .prepare(
      `SELECT from_note, to_note, basis, origin, relation, evidence, evidence_kind,
              evidence_material_id, evidence_page, evidence_para_start, evidence_para_end
         FROM graph_edges
         WHERE from_note IN (SELECT value FROM json_each(?))
           AND to_note IN (SELECT value FROM json_each(?))
        ORDER BY id`,
    )
    .all(drawnIds, drawnIds)
    .map((row) => edgePayload(row, materialsById, { db, materialOfNote }))
  // t51: 关联（related）是"这两个我想到一起"，默认不画；前置/推导是结构性的，
  // 默认画。返回里两者都在，只靠 `drawable` 区分，界面不必再判类型。
  const allEdges = allEdgesRaw
  const drawnEdges = allEdges.filter((edge) => edge.drawable)
  const hiddenEdges = allEdges.filter((edge) => !edge.drawable)
  const views = buildGraphViews({
    notes,
    materials,
    outlines: request.outlines ?? outlineForMaterials(db, paths, materials),
    showEmptyBooks: scope.kind === GRAPH_SCOPES.ALL,
    edges: drawnEdges,
  })
  // t50: one partition of the drawn notes by the requested key. Same shape for
  // every dimension — the UI renders regions, not four different views.
  const partitionNotes = notes.filter((note) => note.outsideScope !== true)
  const grouping = groupingView({
    notes: scope.kind === GRAPH_SCOPES.ROOTS && parseGroupBy(request.groupBy) === 'tag'
      ? partitionNotes.map((note) => ({ ...note, tags: note.tags.filter((tag) => tagInGraphRoots(tag, scope.roots)) }))
      : partitionNotes,
    edges: drawnEdges,
    materials,
    // t52：tag 空间切换（只对 tag 维度有意义，其余维度无副作用）。
    space: request.space,
    chapter: views.chapter,
    groupBy: request.groupBy,
  })
  return {
    ok: true,
    // Default view is the chapter graph (§4.1.1 rule 2). The client reads this
    // instead of hard-coding a default, so the contract is visible on the wire.
    defaultGroupBy: DEFAULT_GROUP_BY,
    // 分区 = 换分组键（2026-11-08）。`groupBy` 回显、`dimensions` 是可选值，
    // 界面照这两个字段做选择器，不写死四种。
    groupBy: grouping.groupBy,
    dimensions: grouping.dimensions,
    availableRoots: result.availableRoots,
    grouping: {
      ...grouping,
      counts: { ...grouping.counts, omitted: omitted, universe: total },
      note: scope.kind === GRAPH_SCOPES.ROOTS
        ? grouping.note
        : `${grouping.note} 图上共 ${drawn} 张${omitted > 0 ? `，图外还有 ${omitted} 张没画` : '（没有图外的）'}。`,
    },
    // Which slice was drawn, and what is left out — the honest picture that the
    // old "top 100, silently" payload could not give.
    scope: {
      kind: scope.kind,
      label: scope.label,
      materialId: scope.materialId || null,
      query: scope.query || null,
      roots: scope.roots,
      total,
      drawn,
      omitted,
      limit,
      kindLabel: { [GRAPH_SCOPES.ALL]: '全部笔记', [GRAPH_SCOPES.MATERIAL]: '当前资料', [GRAPH_SCOPES.QUERY]: '当前筛选', [GRAPH_SCOPES.ROOTS]: '学科范围' }[scope.kind],
      // t48: 命中 / 邻居 / 合计 三个数分开报，截断说明白。
      counts: {
        hits: result.hitCount,
        neighbors: result.neighborCount,
        total: drawn,
        hitsTotal: result.hitsTotal,
        hitsOmitted: result.hitsOmitted,
        neighborCandidates: result.neighborCandidates,
        neighborsOmitted: result.neighborsOmitted,
        omitted,
        cap: limit,
        neighborMaxNodes: GRAPH_NEIGHBOR_MAX_NODES,
        neighborMaxEdges: GRAPH_NEIGHBOR_MAX_EDGES,
      },
      expansion: result.expansion,
      note: scopeNote(scope, {
        drawn,
        hits: result.hitCount,
        neighbors: result.neighborCount,
        hitsOmitted: result.hitsOmitted,
        neighborsOmitted: result.neighborsOmitted,
        expansion: result.expansion,
      }),
    },
    seeAll: { label: scope.kind === GRAPH_SCOPES.ROOTS ? '去笔记列表' : '去列表看全部', url: seeAllUrl(scope), total },
    views,
    nodes,
    edges: drawnEdges,
    materials: materials.map((material) => ({
      id: material.id,
      title: material.title,
      format: material.format,
      status: material.status,
      pageCount: material.page_count,
      path: material.path,
    })),
    // t51: hidden edges are returned, not dropped — the panel can offer
    // 「显示关联」later without a second request.
    hiddenEdges,
    stats: {
      nodes: nodes.length,
      edges: drawnEdges.length,
      hiddenRelated: hiddenEdges.length,
      total,
      omitted,
      hits: result.hitCount,
      neighbors: result.neighborCount,
    },
  }
}

/**
 * One edge as the panel sees it (t51).
 *
 * - `kind`: `knowledge`（前置/推导/关联）or `structural`（连边器写的顺序/同组边，
 *   它没有知识关系，页面不该画成"从属"）；
 * - `evidence` + `evidenceKind`：模型写的 `anchor`、用户口述的 `user-statement`、
 *   连边器写的 `structural`；
 * - `anchor`：`{materialId, page, paraStart, paraEnd, href}`，`href` 能直接跳到原文页；
 * - `drawable`：关联默认 false（其余默认 true）。
 *
 * @param {any} row
 * @param {Map<string, any>} materialsById
 * @returns {object}
 */
function edgePayload(row, materialsById, context = {}) {
  const { db, materialOfNote } = context
  const reference = row.evidence_material_id
  const material = reference == null ? null : materialsById.get(reference) ?? getMaterial(db, reference)
  const id = material?.id ?? reference
  const anchor = id == null ? null : {
    materialId: String(id),
    page: row.evidence_page === null ? null : Number(row.evidence_page),
    paraStart: row.evidence_para_start === null ? null : Number(row.evidence_para_start),
    paraEnd: row.evidence_para_end === null ? null : Number(row.evidence_para_end),
    // Same reader route the note list uses: `?materialId=…&page=…` opens the source.
    href: `/study-notes/reader?materialId=${encodeURIComponent(String(id))}`
      + (row.evidence_page === null ? '' : `&page=${row.evidence_page}`),
    materialTitle: material?.title ?? null,
  }
  const structural = String(row.basis) !== 'manual'
  return {
    from: row.from_note,
    to: row.to_note,
    kind: structural ? 'structural' : 'knowledge',
    relation: structural ? null : row.relation,
    relationLabel: structural ? '结构（顺序 / 同组）' : (RELATION_LABELS[row.relation] ?? row.relation),
    // t55：原文一字不改，解析出的链接单独给；解析不到的标 pending（界面画虚链接）。
    evidence: row.evidence ?? null,
    evidenceKind: row.evidence_kind ?? (structural ? 'structural' : null),
    links: row.evidence === null || row.evidence === undefined
      ? []
      : resolveEvidenceLinks(db, String(row.evidence), { materialId: materialOfNote?.get(row.from_note) ?? null }).links,
    anchor,
    drawable: row.relation !== 'related',
    basis: row.basis,
    origin: row.origin,
  }
}

/** Relation labels, mirroring `graph-edges.js` (kept local to avoid a cycle). */
const RELATION_LABELS = Object.freeze({
  subordinate: '从属',
  prerequisite: '前置',
  derivation: '推导',
  contrast: '对比',
  related: '关联',
})

/**
 * The one sentence the graph shows about its scope.
 *
 * Query scope says 「命中 N · 邻居 M · 合计 K」 and, when the cap or the neighbour
 * budget cut something, says so explicitly — the client renders this string, it
 * does not re-derive the numbers (t45's rule).
 *
 * @param {{ kind: string, label: string }} scope
 * @param {{ drawn: number, hits: number, neighbors: number, hitsOmitted: number, neighborsOmitted: number, expansion: object }} counts
 * @returns {string}
 */
export function scopeNote(scope, counts) {
  if (scope.kind === GRAPH_SCOPES.ROOTS) {
    if (counts.hits === 0) return `${scope.label} 没有笔记。`
    const parts = [`范围内 ${counts.hits} 张 · 范围外邻居 ${counts.neighbors} 张 · 合计 ${counts.drawn} 张。`]
    if (counts.hitsOmitted > 0) parts.push(`范围内还有 ${counts.hitsOmitted} 张没画。`)
    if (counts.neighborsOmitted > 0) parts.push(`范围外邻居还有 ${counts.neighborsOmitted} 张没画。`)
    return parts.join(' ')
  }
  if (scope.kind === GRAPH_SCOPES.QUERY) {
    const head = `命中 ${counts.hits} 张 · 邻居 ${counts.neighbors} 张 · 合计 ${counts.drawn} 张`
    const parts = [`图上画的是${scope.label}：${head}。`]
    if (counts.hitsOmitted > 0) parts.push(`命中还有 ${counts.hitsOmitted} 张没画。`)
    if (counts.neighborsOmitted > 0) parts.push(`邻居还有 ${counts.neighborsOmitted} 张没画（一次最多展开 ${GRAPH_NEIGHBOR_MAX_NODES} 个邻居）。`)
    if (counts.hitsOmitted === 0 && counts.neighborsOmitted === 0) parts.push('没有被截断。')
    if (counts.expansion?.truncated === true) parts.push(counts.expansion.note ?? '')
    return parts.filter((part) => part !== '').join(' ')
  }
  if (counts.hitsOmitted === 0) return `图上画的是${scope.label}，共 ${counts.drawn} 张（没有图外的）。`
  return `图上画的是${scope.label}：画了 ${counts.drawn} 张，图外还有 ${counts.hitsOmitted} 张没画（点「去列表看全部」）。`
}

/**
 * Where "see them all" points: the note list, filtered by the same scope.
 *
 * @param {{ kind: string, materialId: string, query: string }} scope
 * @returns {string}
 */
export function seeAllUrl(scope) {
  if (scope.kind === GRAPH_SCOPES.MATERIAL) {
    return `/study-notes/note?order=reading&materialId=${encodeURIComponent(scope.materialId)}`
  }
  if (scope.kind === GRAPH_SCOPES.QUERY) {
    return `/study-notes/note?query=${encodeURIComponent(scope.query)}`
  }
  return '/study-notes/note'
}
