import test from 'node:test'
import assert from 'node:assert/strict'

import cytoscape from '../web/vendor/cytoscape/cytoscape.bundle.mjs'

import { relationGraphLayout, graphDetail, regionTitlePlacement, regionShape, CARD } from '../web/relation-graph-layout.js'

const note = (id, regionTag) => ({ id, regionTag })
const edge = (from, to, relation = 'prerequisite') => ({ from, to, relation })
// A ray crossing test also accepts contours that tuck in between branches.
function inside(point, polygon) {
  let enclosed = false
  for (const [i, a] of polygon.entries()) {
    const b = polygon[(i + 1) % polygon.length]
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
    if (Math.abs(cross) < 1e-8 && point.x >= Math.min(a.x, b.x) && point.x <= Math.max(a.x, b.x) &&
        point.y >= Math.min(a.y, b.y) && point.y <= Math.max(a.y, b.y)) return true
    if ((a.y > point.y) !== (b.y > point.y) &&
        point.x < a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y)) enclosed = !enclosed
  }
  return enclosed
}

test('nested contours contain their children and exclude interleaved foreign cards', () => {
  const nodes = [
    note('a', 'A/甲'), note('b', 'B/乙'), note('c', 'A/丙'), note('d', 'B/乙'),
    note('e', 'A/甲'), note('f', 'A'),
  ]
  const { positions, regions } = relationGraphLayout(nodes, [edge('a', 'e'), edge('b', 'e')])
  for (const region of regions) {
    for (const node of nodes) {
      const point = positions.get(node.id)
      const member = node.regionTag === region.tag || node.regionTag.startsWith(region.tag + '/')
      if (member) {
        for (const dx of [-CARD.width / 2, CARD.width / 2]) {
          for (const dy of [-CARD.height / 2, CARD.height / 2]) {
            assert.ok(inside({ x: point.x + dx, y: point.y + dy }, region.outline), region.tag + ': ' + node.id)
          }
        }
      } else {
        // Disjoint bounding boxes also exclude foreign card corners.
        const b = region.bounds
        assert.ok(point.x + CARD.width / 2 < b.left || point.x - CARD.width / 2 > b.right ||
          point.y + CARD.height / 2 < b.top || point.y - CARD.height / 2 > b.bottom, region.tag + ': ' + node.id)
      }
    }
    const parent = regions.find((item) => item.tag === region.parent)
    if (parent) {
      assert.ok(region.outline.every((point) => inside(point, parent.outline)))
      assert.ok(parent.header.bottom < region.bounds.top)
    }
  }
  assert.ok(regions.find((item) => item.tag === 'A').outline.length > 4, 'an uneven region has a shaped outline')
})

test('a parent outline leaves the empty sides of a narrow branch outside without extending links', () => {
  const nodes = [note('a0', 'A/first'), note('a1', 'A/first'), note('b0', 'A/second'), note('b1', 'A/second')]
  const edges = [edge('a0', 'b0'), edge('b0', 'b1'), edge('a1', 'b1', 'related')]
  const { positions, regions } = relationGraphLayout(nodes, edges, 1, 620)
  const [parent, ...children] = regions
  const { left, right } = parent.bounds
  const narrowerRow = positions.get('b0').y
  assert.ok(!inside({ x: left + CARD.padding * 2, y: narrowerRow }, parent.outline))
  assert.ok(!inside({ x: right - CARD.padding * 2, y: narrowerRow }, parent.outline))
  assert.ok(children.every(region => region.outline.every(point => inside(point, parent.outline))))
  // Rounded-up center distances measured on the same fixture before reshaping the contour.
  for (const [i, { from, to, relation }] of edges.entries()) {
    const a = positions.get(from), b = positions.get(to)
    assert.ok(Math.hypot(b.x - a.x, b.y - a.y) <= [212, 118, 322][i])
    if (relation === 'prerequisite') assert.ok(a.y < b.y)
  }
})

test('only prerequisites assign ranks, and adjacent rows follow prerequisite neighbours', () => {
  const nodes = ['a', 'b', 'c', 'd', 'e'].map((id) => note(id, 'A'))
  const edges = [edge('a', 'd'), edge('b', 'c'), edge('d', 'e', 'related'), edge('x', 'a')]
  const { positions, ranks } = relationGraphLayout(nodes, edges)
  assert.deepEqual([...ranks].sort(), [['a', 0], ['b', 0], ['c', 1], ['d', 1], ['e', 0]])
  assert.ok(positions.get('a').y < positions.get('d').y)
  assert.ok(positions.get('d').x < positions.get('c').x)
  assert.deepEqual(relationGraphLayout([...nodes].reverse(), [...edges].reverse()), relationGraphLayout(nodes, edges))
})

test('a prerequisite cycle stays bounded and still ranks its outgoing dependencies', () => {
  const nodes = ['a', 'b', 'c'].map((id) => note(id, 'A'))
  const { positions, ranks } = relationGraphLayout(nodes, [edge('a', 'b'), edge('b', 'a'), edge('b', 'c')])
  assert.ok(Math.max(...ranks.values()) < nodes.length)
  assert.ok(positions.get('b').y < positions.get('c').y)
})

test('the map fades continuously and keeps far labels at readable screen sizes', () => {
  assert.deepEqual(graphDetail(0.4), { cards: 0, labels: 0, topFont: 22, childFont: 15, parent: 1, edges: 0 })
  assert.ok(Math.abs(graphDetail(0.6).cards - 0.5) < 1e-12)
  assert.ok(graphDetail(0.46).labels > 0 && graphDetail(0.46).labels < 1)
  assert.equal(graphDetail(0.75).cards, 1)
  assert.equal(graphDetail(1).parent, 0)
  assert.ok(graphDetail(1).edges > 0)
})

test('a mirrored parent title moves from the reserved map heading to the upper-left inset', () => {
  const bounds = { left: 0, right: 1200, top: 0, bottom: 1500 }
  const header = { left: 880, right: 1200, top: 1429, bottom: 1500 }
  const outline = [{ x: 224, y: 0 }, { x: 900, y: 0 }, { x: 1200, y: 250 },
    { x: 1200, y: 1500 }, { x: 0, y: 1500 }, { x: 0, y: 250 }]
  const region = { bounds, header, outline, hasChildren: true }
  const distant = regionTitlePlacement(region, graphDetail(0.4))
  assert.equal(distant.y, (header.top + header.bottom) / 2)
  assert.equal(distant.left, header.left)
  const enlarged = regionTitlePlacement(region, graphDetail(0.6))
  assert.ok(enlarged.y >= bounds.top && enlarged.y < bounds.top + CARD.padding * 2)
  assert.ok(enlarged.left >= outline[0].x && enlarged.left < outline[0].x + CARD.padding)
  assert.ok(enlarged.alignment > 0.99)
  const leaf = regionTitlePlacement({ ...region, hasChildren: false }, graphDetail(1))
  assert.equal(leaf.y, distant.y)
})

test('vendored Cytoscape uses the computed contour and keeps model bounds across LOD', () => {
  const nodes = [note('a', 'A/甲'), note('b', 'A/乙'), note('c', 'A/乙')]
  const { positions, regions } = relationGraphLayout(nodes, [edge('b', 'c')])
  const parent = regions.find((region) => region.tag === 'A')
  const { left, right, top, bottom } = parent.bounds
  const shape = regionShape(parent)
  assert.equal(shape.shape, 'polygon')
  const cy = cytoscape({
    headless: true, styleEnabled: true,
    elements: [
      { data: { id: 'region', width: right - left, height: bottom - top, ...shape },
        position: { x: (left + right) / 2, y: (top + bottom) / 2 } },
      ...nodes.map(({ id }) => ({ data: { id, card: true }, position: positions.get(id) })),
    ],
    style: [{ selector: '#region', style: {
      shape: 'data(shape)', 'shape-polygon-points': 'data(polygon)', width: 'data(width)', height: 'data(height)',
    } }],
  })
  try {
    const region = cy.getElementById('region')
    const before = region.boundingBox()
    assert.equal(region.style('shape'), 'polygon')
    assert.ok(region.style('shape-polygon-points').split(' ').length > 8)
    for (const zoom of [0.4, 0.6, 1]) {
      cy.zoom(zoom)
      cy.nodes('[card]').style('opacity', graphDetail(zoom).cards)
      assert.deepEqual(region.boundingBox(), before)
    }
  } finally {
    cy.destroy()
  }
})

test('a dense tag fits as a map in the sidebar without reversing prerequisites', () => {
  const nodes = Array.from({ length: 60 }, (_, i) => note(String(i).padStart(2, '0'), 'A'))
  const { positions, regions } = relationGraphLayout(nodes, [edge('00', '59')], 1.2, 600)
  const { left, top, right, bottom } = regions[0].bounds
  assert.ok(Math.min((600 - 64) / (right - left), (520 - 64) / (bottom - top)) >= 0.3)
  assert.ok(Math.max(...nodes.slice(0, -1).map(({ id }) => positions.get(id).y)) < positions.get('59').y)
  for (const [i, a] of [...positions.values()].entries()) {
    for (const b of [...positions.values()].slice(i + 1)) {
      assert.ok(Math.abs(a.x - b.x) >= CARD.width || Math.abs(a.y - b.y) >= CARD.height)
    }
  }
})


test('overview uses the same card order inside tag regions as subject scope', () => {
  const nodes = [
    { ...note('a', '核物理/壳模型'), label: '第10节' },
    { ...note('z', '核物理/壳模型'), label: '第2节' },
    { ...note('b', '核物理/衰变'), label: '第1节' },
  ]
  const overview = relationGraphLayout([...nodes, note('other', '光学')], [], 1, 550)
  const subject = relationGraphLayout(nodes, [], 1, 550, { scoped: true })
  function localPositions(layout) {
    const { left, top } = layout.regions.find(region => region.tag === '核物理').bounds
    return nodes.map(({ id }) => {
      const { x, y } = layout.positions.get(id)
      return { x: x - left, y: y - top }
    })
  }
  assert.ok(subject.positions.get('z').x < subject.positions.get('a').x)
  assert.deepEqual(localPositions(overview), localPositions(subject))
})

test('subject layout repacks subtopics and excludes outside prerequisites from its ranks', () => {
  const nodes = ['A', 'B', 'C', 'D', 'E'].map((tag) => note(tag, 'subject/' + tag))
  nodes.push({ ...note('outside', 'other'), outsideScope: true })
  const edges = [edge('outside', 'A'), edge('A', 'B')]
  const full = relationGraphLayout(nodes, edges, 1, 500)
  const focused = relationGraphLayout(nodes, edges, 1, 500, { scoped: true })
  const inner = relationGraphLayout(nodes.slice(0, -1), edges, 1, 500, { scoped: true })
  assert.equal(focused.ranks.get('A'), 0)
  assert.equal(focused.ranks.get('B'), 1)
  assert.equal(full.ranks.get('A'), 1)
  const separation = (layout) => layout.positions.get('B').y - layout.positions.get('A').y
  assert.ok(separation(focused) > 0 && separation(focused) < separation(full))
  assert.deepEqual(focused.regions, inner.regions)
  assert.deepEqual(focused.positions.get('B'), inner.positions.get('B'))
  const subject = focused.regions.find((region) => region.tag === 'subject')
  assert.ok(subject.bounds.right < full.regions.find((region) => region.tag === 'subject').bounds.right)
  assert.ok(focused.positions.get('outside').y - CARD.height / 2 > subject.bounds.bottom)
})

test('parallel branches that fit the sidebar stay adjacent and align their prerequisite levels', () => {
  const nodes = [
    note('f0', '能带/自由电子'), note('f1', '能带/自由电子'), note('f2', '能带/自由电子'),
    note('b0', '能带/束缚电子'), note('b1', '能带/束缚电子'),
  ]
  const edges = [edge('f0', 'f1'), edge('f1', 'f2'), edge('b0', 'b1')]
  const { positions, regions } = relationGraphLayout(nodes, edges, 0.6, 360, { scoped: true })
  assert.equal(positions.get('f0').y, positions.get('b0').y)
  assert.equal(positions.get('f1').y, positions.get('b1').y)
  const free = regions.find(region => region.tag === '能带/自由电子').bounds
  const bound = regions.find(region => region.tag === '能带/束缚电子').bounds
  assert.ok(free.right < bound.left || bound.right < free.left)
})

test('knowledge relations use compact card spacing with room for labels and arrows', () => {
  const nodes = [note('a', 'A'), note('b', 'A'), note('c', 'A')]
  const { positions } = relationGraphLayout(nodes, [edge('a', 'c')])
  const height = positions.get('c').y - positions.get('a').y
  const width = Math.abs(positions.get('a').x - positions.get('b').x)
  assert.ok(height >= CARD.height + 2 * CARD.padding && height <= 2 * CARD.height)
  assert.ok(width >= CARD.width + 2 * CARD.padding && width <= CARD.width + 3 * CARD.padding)
})

test('all relation kinds bring linked cards and sibling regions together without assigning ranks', () => {
  for (const separate of [false, true]) {
    const nodes = ['a', 'b', 'c', 'd', 'e'].map(id => note(id, separate ? 'subject/' + id : 'subject'))
    const edges = [edge('a', 'e', 'related'), edge('e', 'd', 'contrast')]
    const layout = relationGraphLayout(nodes, edges, 0.6, 600, { scoped: true })
    const distance = (a, b) => Math.hypot(layout.positions.get(a).x - layout.positions.get(b).x,
      layout.positions.get(a).y - layout.positions.get(b).y)
    assert.ok(distance('a', 'e') < distance('a', 'b'))
    assert.ok(distance('e', 'd') < distance('e', 'c'))
    assert.ok([...layout.ranks.values()].every(rank => rank === 0))
    assert.deepEqual(relationGraphLayout([...nodes].reverse(), [...edges].reverse(), 0.6, 600, { scoped: true }), layout)
  }
})

test('unconstrained cards stay with their region instead of stretching back to global rank zero', () => {
  const nodes = [
    ...['bond', 'crystal', 'diffraction', 'band'].map(id => note(id, 'subject/' + id)),
    note('molecule', 'subject/band/bound/molecule'), note('hetero', 'subject/band/bound/molecule'),
    note('chain', 'subject/band/bound/chain'),
    note('diatomic', 'subject/band/bound/two-site'), note('ssh', 'subject/band/bound/two-site'),
  ]
  const sequence = ['bond', 'crystal', 'diffraction', 'band', 'molecule', 'chain', 'diatomic']
  const edges = sequence.slice(1).map((id, i) => edge(sequence[i], id))
  edges.push(edge('diatomic', 'ssh', 'derivation'))
  for (const scoped of [false, true]) {
    const layout = relationGraphLayout(nodes, edges, 1, 550, { scoped })
    assert.equal(layout.ranks.get('ssh'), 0, 'a derivation must not invent a prerequisite')
    assert.equal(layout.ranks.get('hetero'), 0)
    for (const [a, b] of [['molecule', 'hetero'], ['diatomic', 'ssh']]) {
      assert.equal(layout.positions.get(a).y, layout.positions.get(b).y, 'same-group cards share a local row')
    }
    for (const e of edges.filter(e => e.relation === 'prerequisite')) {
      assert.ok(layout.positions.get(e.from).y < layout.positions.get(e.to).y)
    }
    assert.deepEqual(relationGraphLayout([...nodes].reverse(), [...edges].reverse(), 1, 550, { scoped }), layout)
  }
})

test('a populated region uses both axes and adapts to the canvas shape without reversing prerequisites', () => {
  const nodes = [...Array.from({ length: 6 }, (_, i) => note('n' + i, 'subject/models')), note('next', 'subject/next')]
  const edges = nodes.slice(0, 6).map(n => edge(n.id, 'next'))
  for (const scoped of [false, true]) {
    const layout = relationGraphLayout(nodes, edges, 1, 550, { scoped })
    const cards = nodes.slice(0, 6).map(n => layout.positions.get(n.id))
    assert.ok(new Set(cards.map(p => p.x)).size > 1)
    assert.ok(new Set(cards.map(p => p.y)).size > 1, 'six cards must not become one long horizontal row')
    const b = layout.regions.find(r => r.tag === 'subject/models').bounds
    assert.ok((b.right - b.left) / (b.bottom - b.top) <= 2, 'the region stays balanced on a square canvas')
    assert.ok(cards.every(p => p.y < layout.positions.get('next').y), 'the whole wrapped rank remains above its successor')
    for (const [i, a] of cards.entries()) for (const other of cards.slice(i + 1)) {
      assert.ok(Math.abs(a.x - other.x) >= CARD.width || Math.abs(a.y - other.y) >= CARD.height)
    }
    const wide = relationGraphLayout(nodes, edges, 3, 1000, { scoped })
    const wideBox = wide.regions.find(r => r.tag === 'subject/models').bounds
    assert.ok(wideBox.right - wideBox.left > b.right - b.left)
    assert.ok(wideBox.bottom - wideBox.top < b.bottom - b.top)
  }
})

test('connected noninterleaving regions sit above their successor instead of spreading the whole map sideways', () => {
  const nodes = [note('bond', 'subject/bond'), note('crystal', 'subject/crystal'),
    note('diffraction', 'subject/diffraction'), note('ewald', 'subject/diffraction'),
    ...Array.from({ length: 6 }, (_, i) => note('free' + i, 'subject/band/free')),
    note('overview', 'subject/band'),
    note('molecule', 'subject/band/bound/molecule'), note('hetero', 'subject/band/bound/molecule'),
    note('chain', 'subject/band/bound/chain'),
    note('two-site', 'subject/band/bound/two-site'), note('ssh', 'subject/band/bound/two-site')]
  const sequence = ['bond', 'crystal', 'diffraction', 'free0', 'molecule', 'chain', 'two-site']
  const edges = sequence.slice(1).map((id, i) => edge(sequence[i], id))
  edges.push(edge('two-site', 'ssh', 'derivation'))
  for (const scoped of [false, true]) {
    const layout = relationGraphLayout(nodes, edges, 1.05, 480, { scoped })
    const { regions, positions } = layout
    assert.deepEqual(relationGraphLayout([...nodes].reverse(), [...edges].reverse(), 1.05, 480, { scoped }), layout)
    const band = regions.find(r => r.tag === 'subject/band').bounds
    const diffraction = regions.find(r => r.tag === 'subject/diffraction').bounds
    assert.ok(diffraction.bottom < band.top, 'diffraction belongs directly above the band region')
    const x = positions.get('diffraction').x
    assert.ok(x >= band.left && x <= band.right)
    assert.ok(Math.abs(x - positions.get('free0').x) < CARD.width, 'the linked cards stay horizontally aligned')
    for (const e of edges.filter(e => e.relation === 'prerequisite')) assert.ok(positions.get(e.from).y < positions.get(e.to).y)
    for (const region of regions) for (const node of nodes) {
      if (node.regionTag === region.tag || node.regionTag.startsWith(region.tag + '/')) continue
      const p = positions.get(node.id), b = region.bounds
      assert.ok(p.x + CARD.width / 2 < b.left || p.x - CARD.width / 2 > b.right ||
        p.y + CARD.height / 2 < b.top || p.y - CARD.height / 2 > b.bottom, region.tag + ': ' + node.id)
    }
  }
})

test('interleaving prerequisite regions stay side by side with their shared vertical order', () => {
  const nodes = [note('a0', 'subject/A'), note('a1', 'subject/A'), note('b0', 'subject/B'), note('b1', 'subject/B')]
  const sequence = ['a0', 'b0', 'a1', 'b1']
  const edges = sequence.slice(1).map((id, i) => edge(sequence[i], id))
  for (const scoped of [false, true]) {
    const { positions, regions } = relationGraphLayout(nodes, edges, 1, 550, { scoped })
    const a = regions.find(r => r.tag === 'subject/A').bounds
    const b = regions.find(r => r.tag === 'subject/B').bounds
    assert.ok(a.right < b.left || b.right < a.left)
    assert.ok(a.top < b.bottom && b.top < a.bottom, 'interleaving regions share a vertical range')
    for (const e of edges) assert.ok(positions.get(e.from).y < positions.get(e.to).y)
  }
})

test('independent regions use a two-dimensional arrangement without inventing prerequisite ranks', () => {
  const nodes = Array.from({ length: 6 }, (_, i) => note('n' + i, 'subject/group' + i))
  for (const scoped of [false, true]) {
    const { positions, ranks, regions } = relationGraphLayout(nodes, [], 1, 550, { scoped })
    assert.ok(new Set([...positions.values()].map(p => p.x)).size > 1)
    assert.ok(new Set([...positions.values()].map(p => p.y)).size > 1)
    assert.ok([...ranks.values()].every(rank => rank === 0))
    const b = regions.find(r => r.tag === 'subject').bounds
    assert.ok((b.right - b.left) / (b.bottom - b.top) < 2)
  }
})
