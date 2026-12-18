/**
 * Deterministic layout. No force simulation, no random order, no animation.
 *
 * The design's first rule (§4.1.1): "同一张图每次打开，节点位置一模一样。
 * 力导向每次刷新都在动，看两次就不认得路了。" So this module is a pure
 * function of the view model:
 *
 * - views with a parent/child structure (章节图, 标签分组) get a **tree layout**:
 *   one row per node, indented by depth, in document order;
 * - the relation view gets a **deterministic grid**: nodes sorted by degree
 *   (ties by id), placed left-to-right, top-to-bottom.
 *
 * `width/height/positions` are computed here and shipped to the browser, so the
 * client never invents coordinates. Running it twice on the same view yields
 * byte-identical JSON (tested).
 *
 * @module study-notes/graph-layout
 */

/** Row heights per node kind; a note row is shorter than a structural row. */
const ROW_HEIGHT = { book: 34, chapter: 30, section: 28, tagGroup: 32, note: 26 }

/** Left indent per depth level. */
const INDENT = 14

/** Longest label drawn before the renderer truncates (kept here so layout is stable). */
export const MAX_LABEL_CHARS = 26

/**
 * Tree views are drawn at **real pixel size** (no viewBox scaling): a 2.5×
 * upscaled SVG makes 11px text look like 28px and pushes labels out of the
 * panel. The panel scrolls; the graph does not stretch.
 */
export const TREE_WIDTH = 340

/** Row spacing for the relation view. */
const CELL = { width: 340, height: 44 }

/**
 * Lay out one view.
 *
 * @param {{ kind: string, nodes: any[], edges?: any[] }} view
 * @returns {{
 *   width: number,
 *   height: number,
 *   positions: Record<string, { x: number, y: number }>,
 *   rows: { id: string, y: number, height: number, depth: number }[],
 *   columns: { x: number, depth: number }[],
 *   kind: 'tree'|'grid',
 * }}
 */
export function layoutView(view) {
  const nodes = Array.isArray(view?.nodes) ? view.nodes : []
  if (view?.kind === 'relations') return gridLayout(nodes, view.edges ?? [])
  return treeLayout(nodes)
}

/**
 * One row per node, depth-indented, in the order the view model produced.
 *
 * @param {any[]} nodes
 * @returns {object}
 */
export function treeLayout(nodes) {
  const positions = {}
  const rows = []
  let y = 8
  for (const node of nodes) {
    const height = ROW_HEIGHT[node.kind] ?? 22
    const x = 10 + Math.max(0, Number(node.depth) || 0) * INDENT
    positions[node.id] = { x, y: y + height / 2 }
    rows.push({ id: node.id, x, y, height, depth: Number(node.depth) || 0 })
    y += height
  }
  const maxDepth = nodes.reduce((max, node) => Math.max(max, Number(node.depth) || 0), 0)
  const width = TREE_WIDTH
  return {
    kind: 'tree',
    width,
    height: Math.max(y + 8, 80),
    positions,
    rows,
    columns: Array.from({ length: maxDepth + 1 }, (_, depth) => ({ x: 10 + depth * INDENT, depth })),
  }
}

/**
 * A **single column** ordered by (degree, id).
 *
 * It is called a grid layout for historical reasons, but one column is the
 * right shape here: the panel is ~340 px wide, a two-line note label needs that
 * width, and 35 relation edges between three columns draw a hairball that
 * hides the labels. One column keeps every label readable and the edges short.
 *
 * @param {any[]} nodes
 * @param {any[]} edges
 * @returns {object}
 */
export function gridLayout(nodes, edges) {
  const degree = new Map(nodes.map((node) => [node.id, 0]))
  for (const edge of edges) {
    if (degree.has(edge.from)) degree.set(edge.from, degree.get(edge.from) + 1)
    if (degree.has(edge.to)) degree.set(edge.to, degree.get(edge.to) + 1)
  }
  const ordered = [...nodes].sort((a, b) => {
    const diff = (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0)
    if (diff !== 0) return diff
    return String(a.id).localeCompare(String(b.id))
  })
  const positions = {}
  const rows = []
  ordered.forEach((node, index) => {
    const x = 18
    const y = 16 + index * CELL.height
    positions[node.id] = { x, y }
    rows.push({ id: node.id, x, y, height: 20, depth: 0 })
  })
  return {
    kind: 'grid',
    width: 18 + 320,
    height: Math.max(60, 30 + ordered.length * CELL.height),
    positions,
    rows,
    columns: [{ x: 18, depth: 0 }],
  }
}

/**
 * Truncate a label for display. Kept here so width maths and drawing agree.
 *
 * @param {string} label
 * @param {number} [max]
 * @returns {string}
 */
export function displayLabel(label, max = MAX_LABEL_CHARS) {
  const text = String(label ?? '')
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/* ══════════════════════════════════════════════════════════════════════════
 * 嵌套区域布局（t47）— 确定性、与层级无关
 *
 * 一次算出**所有**区域框与所有 note 的绝对坐标；层级选择只决定"画哪些"，
 * 不改任何坐标。于是同一张 note 在任何缩放级别/任何层都在同一个位置
 * （设计 §4.1.2.2 硬规矩 1），缩放只改比例。
 * ══════════════════════════════════════════════════════════════════════════ */

/** Outer padding inside a region box, and the gap between sibling boxes. */
export const REGION_PADDING = 18
export const REGION_GAP = 16

/**
 * Lay out nested tag regions deterministically.
 *
 * Level-1 boxes are placed in a row-major grid; a child box sits inside its
 * parent's box; notes that live directly in a region are placed in a grid inside
 * that region's remaining space. No randomness, no clock, no iteration over a Map
 * without sorting.
 *
 * @param {{
 *   regions: { id: string, path: string, level: number, parentId: string|null, childIds: string[], noteIds?: string[] }[],
 *   noteIdsByRegion: Record<string, string[]>,
 *   columns?: number,
 * }} input
 * @returns {{
 *   boxes: Record<string, { x: number, y: number, width: number, height: number, level: number }>,
 *   notes: Record<string, { x: number, y: number }>,
 *   width: number,
 *   height: number,
 * }}
 */
export function regionLayout(input) {
  const regions = [...(input.regions ?? [])].sort((a, b) => a.path.localeCompare(b.path))
  const byId = new Map(regions.map((region) => [region.id, region]))
  const children = new Map()
  const roots = []
  for (const region of regions) {
    if (region.parentId === null || !byId.has(region.parentId)) roots.push(region)
    else {
      if (!children.has(region.parentId)) children.set(region.parentId, [])
      children.get(region.parentId).push(region)
    }
  }
  for (const list of children.values()) list.sort((a, b) => a.path.localeCompare(b.path))

  const noteIdsByRegion = input.noteIdsByRegion ?? {}
  /** @type {Record<string, { x: number, y: number, width: number, height: number, level: number }>} */
  const boxes = {}
  /** @type {Record<string, { x: number, y: number }>} */
  const notes = {}

  const NOTE_COLUMNS = 4
  const NOTE_CELL = 64
  const HEADER = 34

  /** Size needed by the notes directly inside one region. */
  const notesBlockSize = (regionId) => {
    const ids = (noteIdsByRegion[regionId] ?? []).slice().sort()
    if (ids.length === 0) return { width: 0, height: 0 }
    const rows = Math.ceil(ids.length / NOTE_COLUMNS)
    return { width: NOTE_COLUMNS * NOTE_CELL, height: HEADER + rows * NOTE_CELL }
  }

  /** Recursive: place children (which place their own children), then notes. */
  const place = (region, x, y, availableWidth) => {
    const kids = children.get(region.id) ?? []
    const own = notesBlockSize(region.id)
    let cursorY = y + HEADER
    let widest = Math.max(own.width, REGION_PADDING * 2)
    for (const child of kids) {
      const childBox = place(child, x + REGION_PADDING, cursorY, availableWidth - REGION_PADDING * 2)
      cursorY = childBox.y + childBox.height + REGION_GAP
      widest = Math.max(widest, childBox.width + REGION_PADDING * 2)
    }
    let noteCursorY = cursorY
    const ids = (noteIdsByRegion[region.id] ?? []).slice().sort()
    for (const [index, noteId] of ids.entries()) {
      const column = index % NOTE_COLUMNS
      const row = Math.floor(index / NOTE_COLUMNS)
      notes[noteId] = {
        x: x + REGION_PADDING + column * NOTE_CELL + NOTE_CELL / 2,
        y: noteCursorY + HEADER + row * NOTE_CELL + NOTE_CELL / 2,
      }
    }
    if (ids.length > 0) noteCursorY += own.height - HEADER
    const height = Math.max(HEADER + 40, noteCursorY - y + REGION_PADDING)
    const width = Math.max(widest, REGION_PADDING * 2 + NOTE_CELL)
    boxes[region.id] = { x, y, width, height, level: region.level }
    return boxes[region.id]
  }

  const columns = Number.isFinite(input.columns) && input.columns > 0 ? Math.trunc(input.columns) : 3
  const CELL_WIDTH = 380
  const GAP = 28
  let maxY = 0
  let maxX = 0
  for (const [index, root] of roots.entries()) {
    const x = (index % columns) * (CELL_WIDTH + GAP)
    const y = Math.floor(index / columns) * 320
    const box = place(root, x, y, CELL_WIDTH)
    maxY = Math.max(maxY, box.y + box.height)
    maxX = Math.max(maxX, box.x + box.width)
  }
  return { boxes, notes, width: maxX + GAP, height: maxY + GAP }
}
