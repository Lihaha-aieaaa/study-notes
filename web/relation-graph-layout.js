// Model pixels. Spacing follows the card’s existing 8px padding unit.
// The card fits three 13px lines at 1.35 line-height plus 8px padding on each side.
export const CARD = { width: 168, height: 70, font: 13, padding: 8, lineHeight: 1.35 }
const CARD_GAP = CARD.padding * 3
const LAYER = CARD.height + CARD_GAP * 2
const REGION_PAD = CARD.padding * 2
const MAP_ZOOM = 0.4
const FAR_ZOOM = 0.45
const NEAR_ZOOM = 0.75
const EDGE_LABEL_ZOOM = 0.8
const EDGE_LABEL_FULL_ZOOM = 0.9
const TOP_FONT = 22
const CHILD_FONT = 15
const REGION_HEADER = Math.ceil(TOP_FONT / MAP_ZOOM) + REGION_PAD / 2 + 2 * CARD.padding
const clamp = (value) => Math.max(0, Math.min(1, value))

export function graphDetail(zoom) {
  const cards = clamp((zoom - FAR_ZOOM) / (NEAR_ZOOM - FAR_ZOOM))
  return {
    cards,
    // Clear the card area early in the transition; the card fade continues to .75.
    labels: 1 - (1 - cards) ** 3,
    topFont: TOP_FONT - (TOP_FONT - CHILD_FONT) * cards,
    childFont: CHILD_FONT,
    parent: 1 - cards,
    edges: clamp((zoom - EDGE_LABEL_ZOOM) / (EDGE_LABEL_FULL_ZOOM - EDGE_LABEL_ZOOM)),
  }
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0
const boundsOf = (points) => points.reduce((b, p) => ({
  left: Math.min(b.left, p.x), right: Math.max(b.right, p.x),
  top: Math.min(b.top, p.y), bottom: Math.max(b.bottom, p.y),
}), { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity })
const corners = ({ left, right, top, bottom }) => [
  { x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom },
]
const move = (p, x, y) => ({ x: p.x + x, y: p.y + y })
const moveBox = (b, x, y) => ({ left: b.left + x, right: b.right + x, top: b.top + y, bottom: b.bottom + y })

export function regionTitlePlacement({ bounds, header, outline, hasChildren }, detail) {
  const far = hasChildren ? header : bounds
  let near = header
  let alignment = detail.labels
  if (hasChildren && header.bottom === bounds.bottom && header.top > bounds.top) {
    // The reflected layout reserves the map heading at the bottom. Use the
    // padding above the first child as its left-aligned heading when zoomed.
    const top = boundsOf(outline.filter(point => point.y === bounds.top))
    near = { left: top.left, right: top.right, top: top.top, bottom: top.top + REGION_PAD }
    alignment = 1 - (1 - alignment) ** 3
  }
  const blend = (from, to) => from + (to - from) * alignment
  return {
    left: blend(far.left, near.left),
    right: blend(far.right, near.right),
    y: blend((far.top + far.bottom) / 2, (near.top + near.bottom) / 2),
    fontRoom: blend(header.bottom - header.top, near.bottom - near.top),
    alignment,
  }
}

function hull(points) {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  const half = (order) => {
    const line = []
    for (const point of order) {
      while (line.length > 1 && cross(line.at(-2), line.at(-1), point) <= 0) line.pop()
      line.push(point)
    }
    return line.slice(0, -1)
  }
  return half(sorted).concat(half(sorted.reverse()))
}

// Each horizontal band wraps just the children that reach it. If two
// disjoint bands meet at exactly one height, fall back to a simple convex
// outline instead of drawing a self-touching step between them.
function bandOutline(boxes) {
  const limits = [...new Set(boxes.flatMap(box => [box.top, box.bottom]))].sort((a, b) => a - b)
  const left = [], right = []
  for (const [i, top] of limits.slice(0, -1).entries()) {
    const bottom = limits[i + 1]
    const row = boxes.filter(box => box.top < bottom && box.bottom > top)
    if (row.length === 0) continue
    const l = Math.min(...row.map(box => box.left))
    const r = Math.max(...row.map(box => box.right))
    if (left.at(-1)?.y === top && (r <= left.at(-1).x || l >= right.at(-1).x)) {
      return hull(boxes.flatMap(corners))
    }
    left.push({ x: l, y: top }, { x: l, y: bottom })
    right.push({ x: r, y: top }, { x: r, y: bottom })
  }
  const steps = right.concat(left.reverse())
  const distinct = steps.filter((point, i) => point.x !== steps.at(i - 1).x || point.y !== steps.at(i - 1).y)
  return distinct.filter((point, i) => {
    const prev = distinct.at(i - 1), next = distinct[(i + 1) % distinct.length]
    return !((point.x === prev.x && point.x === next.x) || (point.y === prev.y && point.y === next.y))
  })
}

function headerAbove(boxes) {
  const top = Math.min(...boxes.map(box => box.top))
  const first = boxes.filter(box => box.top === top)
  return {
    left: Math.min(...first.map(box => box.left)) - REGION_PAD,
    right: Math.max(...first.map(box => box.right)) + REGION_PAD,
    top: top - REGION_HEADER,
    bottom: top - REGION_PAD / 2,
  }
}

const boxesOverlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
const overlapsSiblings = boxes => boxes.some((a, i) => boxes.slice(0, i).some(b => boxesOverlap(a, b)))

// A reflection keeps every card-to-card distance. Compressing only the gaps
// between occupied rows can shorten links without reversing their direction.
function turnBlockDown(block, byId, rowStep, compress) {
  const rows = new Map()
  let previous
  let y = 0
  for (const row of [...new Set([...block.positions.values()].map(p => -p.y))].sort((a, b) => a - b)) {
    y = previous === undefined || !compress ? row : y + Math.min(rowStep, row - previous)
    rows.set(row, y)
    previous = row
  }
  const positions = new Map()
  const boxesByTag = new Map()
  function addBox(tag, box) {
    if (!boxesByTag.has(tag)) boxesByTag.set(tag, [])
    boxesByTag.get(tag).push(box)
  }
  for (const [id, p] of block.positions) {
    const y = rows.get(-p.y)
    positions.set(id, { x: p.x, y })
    addBox(byId.get(id).join('/'), {
      left: p.x - CARD.width / 2, right: p.x + CARD.width / 2,
      top: y - CARD.height / 2, bottom: y + CARD.height / 2,
    })
  }
  const regions = []
  // Parents precede descendants in the placement. Rebuild from the leaves.
  for (const region of [...block.regions].reverse()) {
    const boxes = boxesByTag.get(region.tag)
    if (overlapsSiblings(boxes)) return null
    const header = headerAbove(boxes)
    const outline = bandOutline([header, ...boxes.map(box => ({
      left: box.left - REGION_PAD, right: box.right + REGION_PAD,
      top: box.top - REGION_PAD, bottom: box.bottom + REGION_PAD,
    }))])
    const bounds = boundsOf(outline)
    regions.push({ ...region, header, outline, bounds })
    addBox(region.parent, bounds)
  }
  const roots = boxesByTag.get('') ?? []
  if (overlapsSiblings(roots)) return null
  const outline = roots.flatMap(corners)
  return { positions, regions: regions.reverse(), outline, bounds: boundsOf(outline) }
}

// When even the uncompressed rows leave no room for relocated headers,
// mirror the whole block. Its original header space and distances are intact.
function reflectBlock(block) {
  const point = ({ x, y }) => ({ x, y: -y })
  const box = ({ left, right, top, bottom }) => ({ left, right, top: -bottom, bottom: -top })
  return {
    positions: new Map([...block.positions].map(([id, p]) => [id, point(p)])),
    regions: block.regions.map(region => ({
      ...region, bounds: box(region.bounds), outline: region.outline.map(point).reverse(), header: box(region.header),
    })),
    bounds: box(block.bounds), outline: block.outline.map(point).reverse(),
  }
}

/** Tag subtrees own disjoint space. Prerequisites are read from top to bottom. */
export function relationGraphLayout(nodes, edges, aspect = 1, mapWidth = Infinity, { scoped = false } = {}) {
  const outside = scoped ? nodes.filter((node) => node.outsideScope) : []
  const local = scoped ? nodes.filter((node) => !node.outsideScope) : nodes
  const noteOrder = new Map(local.map((node) => [node.id, String(node.label ?? node.id)]))
  const natural = new Intl.Collator('zh', { numeric: true })
  const compareNotes = (a, b) => natural.compare(noteOrder.get(a), noteOrder.get(b)) || compare(a, b)
  const root = { children: new Map(), ids: [], tag: '', depth: 0 }
  const byId = new Map()
  const sorted = [...local].sort((a, b) => compareNotes(a.id, b.id))
  for (const node of sorted) {
    const parts = String(node.regionTag ?? '').split('/').filter(Boolean)
    if (parts.length === 0) parts.push('未分组')
    let group = root
    for (const [i, label] of parts.entries()) {
      if (!group.children.has(label)) group.children.set(label, {
        label, tag: parts.slice(0, i + 1).join('/'), parent: group.tag,
        depth: i + 1, children: new Map(), ids: [],
      })
      group = group.children.get(label)
    }
    group.ids.push(node.id)
    byId.set(node.id, parts)
  }

  const outgoing = new Map(sorted.map(({ id }) => [id, new Set()]))
  const links = edges.filter(edge => edge.from !== edge.to && byId.has(edge.from) && byId.has(edge.to))
    .sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to))
  // Reorder within the existing rows/blocks; every relation can suggest
  // proximity, but only prerequisites below may change a node's rank.
  function nearby(items, idsOf) {
    const owner = new Map(items.flatMap((item, index) => [...idsOf(item)].map(id => [id, index])))
    const neighbours = items.map(() => new Set())
    for (const edge of links) {
      const a = owner.get(edge.from)
      const b = owner.get(edge.to)
      if (a === undefined || b === undefined || a === b) continue
      neighbours[a].add(b)
      neighbours[b].add(a)
    }
    const pending = items.map((_, index) => index)
    const ordered = []
    const attached = items.map(() => 0)
    while (pending.length) {
      const last = ordered.at(-1)
      const next = pending.reduce((best, index) => {
        const direct = Number(neighbours[index].has(last)) - Number(neighbours[best].has(last))
        return direct > 0 || (direct === 0 && attached[index] > attached[best]) ? index : best
      }, pending[0])
      pending.splice(pending.indexOf(next), 1)
      ordered.push(next)
      for (const neighbour of neighbours[next]) attached[neighbour] += 1
    }
    return ordered.map(index => items[index])
  }
  for (const edge of edges) {
    if ((edge.relation ?? edge.kind) !== 'prerequisite' || edge.from === edge.to || !byId.has(edge.to)) continue
    outgoing.get(edge.from)?.add(edge.to)
  }
  // A subtree with prerequisites entering or leaving it must keep the
  // same Y origin as its neighbours, even while laying out its own children.
  const sharedRank = new Set()
  {
    for (const [from, targets] of outgoing) {
      const source = byId.get(from)
      for (const to of targets) {
        const target = byId.get(to)
        let shared = 0
        while (shared < source.length && source[shared] === target[shared]) shared += 1
        for (const path of [source, target]) {
          for (let depth = shared + 1; depth <= path.length; depth += 1) {
            sharedRank.add(path.slice(0, depth).join('/'))
          }
        }
      }
    }
  }
  const ranks = new Map(sorted.map(({ id }) => [id, 0]))
  const state = new Map()
  const order = []
  const previous = new Map(sorted.map(({ id }) => [id, []]))
  const visit = (id) => {
    state.set(id, 'visiting')
    for (const to of [...outgoing.get(id)].sort(compare)) {
      // A back edge is still drawn; it cannot be used to assign a finite rank.
      if (state.get(to) === 'visiting') continue
      if (!state.has(to)) visit(to)
      previous.get(to).push(id)
    }
    state.set(id, 'visited')
    order.push(id)
  }
  for (const { id } of sorted) if (!state.has(id)) visit(id)
  for (const id of order.reverse()) {
    for (const from of previous.get(id)) ranks.set(id, Math.max(ranks.get(id), ranks.get(from) + 1))
  }

  // Rank zero is a constraint only for cards that actually join a prerequisite
  // chain. Other cards use the nearest tag family's starting row, rather than
  // stretching their region back to the bottom of the entire graph.
  const rowRanks = new Map(ranks)
  const anchored = sorted.filter(({ id }) => outgoing.get(id).size > 0 || previous.get(id).length > 0)
  for (const { id } of sorted) {
    if (outgoing.get(id).size > 0 || previous.get(id).length > 0) continue
    const path = byId.get(id)
    let depth = 0
    let row = 0
    for (const anchor of anchored) {
      const other = byId.get(anchor.id)
      let shared = 0
      while (shared < path.length && shared < other.length && path[shared] === other[shared]) shared += 1
      if (shared > depth) {
        depth = shared
        row = ranks.get(anchor.id)
      } else if (shared === depth) row = Math.min(row, ranks.get(anchor.id))
    }
    if (depth > 0) rowRanks.set(id, row)
  }

  // The overview width is a ceiling, not a target. Choose a local grid whose
  // padded bounds fit the canvas aspect; pairs remain side by side.
  const columnsPerRank = Math.max(1, Math.floor((mapWidth / MAP_ZOOM - 2 * REGION_PAD + CARD_GAP) / (CARD.width + CARD_GAP)))
  const rowStep = CARD.height + CARD_GAP
  function gridColumns(counts) {
    const limit = Math.min(columnsPerRank, Math.max(...counts.values()))
    let columns = Math.min(2, limit)
    let best = Infinity
    for (let candidate = columns; candidate <= limit; candidate += 1) {
      const width = candidate * (CARD.width + CARD_GAP) - CARD_GAP + 2 * REGION_PAD
      const extra = [...counts.values()].reduce((sum, count) => sum + Math.ceil(count / candidate) - 1, 0)
      const height = CARD.height + REGION_HEADER + REGION_PAD + extra * rowStep +
        (Math.max(...counts.keys()) - Math.min(...counts.keys())) * (scoped ? rowStep : LAYER)
      const error = Math.abs(Math.log(width / height / aspect))
      if (error < best) {
        best = error
        columns = candidate
      }
    }
    return columns
  }
  // A rank keeps a shared vertical band, including every wrapped row, so
  // adjacent prerequisite ranks remain separate across regions.
  const extraRows = new Map()
  function measureRanks(group) {
    const counts = new Map()
    for (const id of group.ids) {
      const rank = rowRanks.get(id)
      counts.set(rank, (counts.get(rank) ?? 0) + 1)
    }
    group.columns = counts.size > 0 ? gridColumns(counts) : 0
    const constrained = new Map()
    for (const id of group.ids) {
      if (outgoing.get(id).size === 0 && previous.get(id).length === 0) continue
      const rank = rowRanks.get(id)
      constrained.set(rank, (constrained.get(rank) ?? 0) + 1)
    }
    for (const rank of counts.keys()) {
      const count = rank < Math.max(...counts.keys()) ? counts.get(rank) : constrained.get(rank) ?? 0
      extraRows.set(rank, Math.max(extraRows.get(rank) ?? 0, Math.ceil(count / group.columns) - 1))
    }
    for (const child of group.children.values()) measureRanks(child)
  }
  measureRanks(root)
  const rankY = new Map()
  let yOfRank = 0
  for (const rank of [...extraRows.keys()].sort((a, b) => a - b)) {
    rankY.set(rank, yOfRank)
    yOfRank -= (scoped ? rowStep : LAYER) + extraRows.get(rank) * rowStep
  }

  function cardsFor(ids, columnsPerRow) {
    const rows = new Map()
    for (const id of ids) {
      const rank = rowRanks.get(id)
      if (!rows.has(rank)) rows.set(rank, [])
      rows.get(rank).push(id)
    }
    const positions = new Map()
    for (const [rank, row] of [...rows].sort(([a], [b]) => a - b)) {
      const score = new Map(row.map((id, index) => {
        const neighbours = previous.get(id).map((from) => positions.get(from)?.x).filter(Number.isFinite)
        return [id, neighbours.length ? neighbours.reduce((a, b) => a + b, 0) / neighbours.length : index * (CARD.width + CARD_GAP)]
      }))
      row.sort((a, b) => score.get(a) - score.get(b) || compareNotes(a, b))
      const columns = Math.min(row.length, columnsPerRow)
      const slots = row.map((_, i) => {
        const rowIndex = Math.floor(i / columns)
        const rowLength = Math.min(columns, row.length - rowIndex * columns)
        return { column: i % columns, row: rowIndex, x: (i % columns - (rowLength - 1) / 2) * (CARD.width + CARD_GAP),
          y: rankY.get(rank) - rowIndex * rowStep }
      })
      const isAnchored = id => outgoing.get(id).size > 0 || previous.get(id).length > 0
      const ordered = nearby(row, id => [id])
      const fixed = ordered.filter(isAnchored)
      fixed.forEach((id, i) => {
        const { x, y } = slots[i]
        positions.set(id, { x, y })
      })
      // Flexible cards can fill spare places near a chain's anchor without
      // moving other prerequisite ranks. Follow nearby cells
      // down each column so a related pair does not jump across a row break.
      const remaining = slots.slice(fixed.length).sort((a, b) => a.column - b.column ||
        (a.column % 2 === 0 ? a.row - b.row : b.row - a.row))
      ordered.filter(id => !isAnchored(id)).forEach((id, i) => {
        const { x, y } = remaining[i]
        positions.set(id, { x, y })
      })
    }
    const outline = [...positions.values()].flatMap(({ x, y }) => corners({
      left: x - CARD.width / 2, right: x + CARD.width / 2, top: y - CARD.height / 2, bottom: y + CARD.height / 2,
    }))
    return { positions, regions: [], outline, bounds: boundsOf(outline) }
  }

  const add = (output, block, x, y) => {
    for (const [id, p] of block.positions) output.positions.set(id, move(p, x, y))
    for (const region of block.regions) output.regions.push({
      ...region, bounds: moveBox(region.bounds, x, y), header: moveBox(region.header, x, y),
      outline: region.outline.map((p) => move(p, x, y)),
    })
  }

  // Place siblings side by side only when their vertical ranges actually overlap.
  function columns(blocks) {
    const output = { positions: new Map(), regions: [], outline: [] }
    const placed = []
    for (const block of nearby(blocks, block => block.positions.keys())) {
      const { bounds: b } = block
      const left = Math.max(0, ...placed.filter((p) => p.bottom + REGION_PAD > b.top && b.bottom + REGION_PAD > p.top)
        .map((p) => p.right + CARD_GAP))
      const x = left - b.left
      placed.push(moveBox(b, x, 0))
      output.outline.push(...block.outline.map((p) => move(p, x, 0)))
      add(output, block, x, 0)
    }
    output.bounds = boundsOf(output.outline)
    return output
  }

  const aspectError = ({ bounds: b }) => Math.abs(Math.log((b.right - b.left) / (b.bottom - b.top) / aspect))

  // Disjoint rank intervals can share horizontal space. Interleaving
  // intervals stay in the same band, preserving every cross-region rank.
  function stackedRanks(blocks) {
    const intervals = blocks.map(block => {
      const rows = [...block.positions.keys()].map(id => rowRanks.get(id))
      return { blocks: [block], low: Math.min(...rows), high: Math.max(...rows) }
    }).sort((a, b) => b.high - a.high || b.low - a.low)
    const bands = []
    for (const interval of intervals) {
      const last = bands.at(-1)
      if (last && interval.high >= last.low) {
        last.blocks.push(...interval.blocks)
        last.low = Math.min(last.low, interval.low)
      } else bands.push(interval)
    }
    if (bands.length < 2) return null
    const output = { positions: new Map(), regions: [], outline: [] }
    let top = 0
    for (const band of bands) {
      const block = columns(band.blocks)
      const offsets = []
      for (const edge of links) {
        for (const [from, to] of [[edge.from, edge.to], [edge.to, edge.from]]) {
          if (block.positions.has(from) && output.positions.has(to)) {
            offsets.push(output.positions.get(to).x - block.positions.get(from).x)
          }
        }
      }
      const dx = offsets.length > 0 ? offsets.reduce((a, b) => a + b, 0) / offsets.length : -block.bounds.left
      const dy = top - block.bounds.top
      output.outline.push(...block.outline.map(p => move(p, dx, dy)))
      add(output, block, dx, dy)
      top += block.bounds.bottom - block.bounds.top + CARD_GAP
    }
    output.bounds = boundsOf(output.outline)
    return output
  }

  // Connected siblings share vertical ranks. Other siblings can be packed on
  // their own shelf without changing the direction of any prerequisite.
  function connectedColumns(blocks) {
    const owner = new Map(blocks.flatMap((block, i) => [...block.positions.keys()].map((id) => [id, i])))
    const parent = blocks.map((_, i) => i)
    const find = (i) => parent[i] === i ? i : find(parent[i])
    for (const [id, index] of owner) {
      for (const target of outgoing.get(id)) {
        const other = owner.get(target)
        if (other !== undefined) parent[find(other)] = find(index)
      }
    }
    const components = new Map()
    blocks.forEach((block, index) => {
      const key = find(index)
      if (!components.has(key)) components.set(key, [])
      components.get(key).push(block)
    })
    return [...components.values()].map(columns)
  }

  function shelves(blocks) {
    blocks = nearby(blocks, block => block.positions.keys())
    const dimensions = blocks.map(({ bounds: b }) => ({ w: b.right - b.left, h: b.bottom - b.top }))
    const area = dimensions.reduce((sum, { w, h }) => sum + (w + CARD_GAP) * (h + CARD_GAP), 0)
    const widest = Math.max(0, ...dimensions.map(({ w }) => w))
    const limit = Math.max(widest, mapWidth / MAP_ZOOM)
    const widths = new Set([Math.max(widest, Math.min(limit, Math.sqrt(area * aspect)))])
    let total = -CARD_GAP
    for (const { w } of dimensions) {
      total += w + CARD_GAP
      if (total <= limit) widths.add(Math.max(widest, total))
    }
    let best
    for (const width of widths) {
      const output = { positions: new Map(), regions: [], outline: [] }
      let x = 0
      let y = 0
      let shelfHeight = 0
      blocks.forEach((block, i) => {
        const { w, h } = dimensions[i]
        if (x > 0 && x + w > width) {
          x = 0
          y += shelfHeight + CARD_GAP
          shelfHeight = 0
        }
        const dx = x - block.bounds.left
        const dy = y - block.bounds.top
        output.outline.push(...block.outline.map((p) => move(p, dx, dy)))
        add(output, block, dx, dy)
        x += w + CARD_GAP
        shelfHeight = Math.max(shelfHeight, h)
      })
      output.bounds = boundsOf(output.outline)
      if (!best || aspectError(output) < aspectError(best)) best = output
    }
    return best
  }

  function layoutGroup(group, tint) {
    const children = [...group.children.values()].sort((a, b) => compare(a.tag, b.tag))
    const blocks = children.map((child) => layoutGroup(child, tint))
    if (group.ids.length) blocks.push(cardsFor(group.ids, group.columns))
    const aligned = columns(blocks)
    // Siblings that fit at reading scale stay together on shared rank rows.
    const fits = aligned.bounds.right - aligned.bounds.left <= mapWidth / NEAR_ZOOM
    const baseline = !sharedRank.has(group.tag) && !fits
      ? shelves(connectedColumns(blocks)) : aligned
    // Only a closed subtree may change its rank origins: moving a branch
    // with external prerequisites would break alignment with its neighbours.
    const stacked = sharedRank.has(group.tag) ? null : stackedRanks(blocks)
    const body = stacked && aspectError(stacked) < aspectError(baseline) ? stacked : baseline
    // Reserve a header at the topmost member. Padded member corners make the
    // outline follow uneven rows instead of filling the whole bounding rectangle.
    const top = body.bounds.top
    const topEdge = body.outline.filter((p) => p.y === top)
    const topBounds = boundsOf(topEdge)
    const header = {
      left: topBounds.left - REGION_PAD, right: topBounds.right + REGION_PAD,
      top: top - REGION_HEADER,
      bottom: top - REGION_PAD / 2,
    }
    const outline = hull(corners(header).concat(body.outline.flatMap(({ x, y }) => corners({
      left: x - REGION_PAD, right: x + REGION_PAD, top: y - REGION_PAD, bottom: y + REGION_PAD,
    }))))
    const bounds = boundsOf(outline)
    const region = { tag: group.tag, parent: group.parent, label: group.label, depth: group.depth,
      hasChildren: children.length > 0, tint, bounds, outline, header }
    return { ...body, outline, bounds, regions: [region, ...body.regions] }
  }

  const topGroups = [...root.children.values()].sort((a, b) => compare(a.tag, b.tag))
  const blocks = topGroups.map(layoutGroup)
  const baseline = shelves(connectedColumns(blocks))
  const stacked = stackedRanks(blocks)
  let map = stacked && aspectError(stacked) < aspectError(baseline) ? stacked : baseline
  if (anchored.length > 0) {
    const hasCrossRootLinks = links.some(edge => byId.get(edge.from)[0] !== byId.get(edge.to)[0])
    const sources = hasCrossRootLinks ? [map] : blocks
    const turned = sources.map(block => turnBlockDown(block, byId, rowStep, true) ??
      turnBlockDown(block, byId, rowStep, false) ?? reflectBlock(block))
    // Pack only unlinked subjects independently. Keep the relative placement
    // of subjects that share links, even when the link does not constrain rank.
    map = hasCrossRootLinks ? turned[0] : shelves(turned)
  }
  // Keep the contextual neighbours in a separate strip. They still have their
  // real edges, but cannot reserve space or raise a prerequisite rank inside.
  const columnsOutside = Math.min(outside.length, columnsPerRank)
  const centre = map.positions.size > 0 ? (map.bounds.left + map.bounds.right) / 2 : 0
  const bottom = map.positions.size > 0 ? map.bounds.bottom : 0
  outside.sort((a, b) => compare(a.id, b.id)).forEach(({ id }, index) => {
    const column = index % columnsOutside
    const count = Math.min(columnsOutside, outside.length - index + column)
    map.positions.set(id, {
      x: centre + (column - (count - 1) / 2) * (CARD.width + CARD_GAP),
      y: bottom + CARD_GAP + CARD.height / 2 + Math.floor(index / columnsOutside) * rowStep,
    })
  })
  return { positions: map.positions, regions: map.regions, ranks }
}

/** The vendored engine accepts arbitrary polygons, but only rounds built-in
 * shapes. Approximate each convex corner with a short quadratic segment. */
export function regionShape({ bounds, outline }) {
  const { left, right, top, bottom } = bounds
  if (outline.length === 4 && outline.every(({ x, y }) => (x === left || x === right) && (y === top || y === bottom))) {
    return { shape: 'round-rectangle', polygon: '-1 -1 1 -1 1 1 -1 1' }
  }
  const radius = REGION_PAD * 2 / 3
  const inset = (p, q) => {
    const t = Math.min(0.5, radius / Math.hypot(q.x - p.x, q.y - p.y))
    return move(p, (q.x - p.x) * t, (q.y - p.y) * t)
  }
  const polygon = outline.flatMap((p, i) => {
    const a = inset(p, outline.at(i - 1))
    const b = inset(p, outline[(i + 1) % outline.length])
    return [0, 0.25, 0.5, 0.75, 1].flatMap((t) => {
      const u = 1 - t
      const x = u * u * a.x + 2 * u * t * p.x + t * t * b.x
      const y = u * u * a.y + 2 * u * t * p.y + t * t * b.y
      return [2 * (x - left) / (right - left) - 1, 2 * (y - top) / (bottom - top) - 1]
    })
  }).join(' ')
  return { shape: 'polygon', polygon }
}
