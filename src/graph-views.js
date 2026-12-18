/**
 * The three graph views: 章节图 (default), 标签分组, 内容关系.
 *
 * These are **view models**, not stores: every node either points at a note id
 * or is a structural node derived from the book outline. Nothing here writes.
 *
 * The one invariant the design insists on (§4.1.1 rule 3) is enforced by
 * construction and tested in `test/graph-views.test.js`:
 *
 *   every node belongs to exactly one group, and a group's `count` is the
 *   length of the node set that clicking it focuses.
 *
 * That is why groups carry `memberNodeIds` and why `focusNodes()` is the only
 * way the UI is allowed to resolve a chip — the number on the chip and the set
 * on screen are the same array.
 *
 * @module study-notes/graph-views
 */
import { layoutView, regionLayout } from './graph-layout.js'
import { chineseToInt, locatePage } from './outline.js'
import { GRAPH_GROUP_BY, UNGROUPED_LABEL, isChapterTagSegment, parseGroupBy, tagSegments } from './notes.js'

export { tagSegments }

/** Node kinds the UI knows how to draw. */
export const NODE_KINDS = Object.freeze(['book', 'chapter', 'section', 'note', 'tagGroup'])

/** Tag dimensions: 同学科 / 同周 / 同标签 (§4.1). */
export const TAG_DIMENSIONS = Object.freeze([
  { id: 'subject', label: '学科' },
  { id: 'week', label: '周' },
  { id: 'tag', label: '标签' },
])

/**
 * Build all three views.
 *
 * @param {{
 *   notes: any[],
 *   materials: any[],
 *   outlines: Map<string, ReturnType<typeof import('./outline.js').buildOutline>> | Record<string, any>,
 *   edges: { from: string, to: string, basis: string, origin: string }[],
 *   showEmptyBooks?: boolean,
 * }} input
 * @returns {{ chapter: object, tags: object, relations: object }}
 */
export function buildGraphViews(input) {
  const notes = Array.isArray(input.notes) ? input.notes : []
  const materials = Array.isArray(input.materials) ? input.materials : []
  const edges = Array.isArray(input.edges) ? input.edges : []
  const outlineFor = (materialId) => {
    if (input.outlines instanceof Map) return input.outlines.get(materialId) ?? null
    return input.outlines?.[materialId] ?? null
  }
  const partitionNotes = notes.filter((note) => note.outsideScope !== true)
  return {
    chapter: chapterView({ notes: partitionNotes, materials, outlineFor, showEmptyBooks: input.showEmptyBooks }),
    tags: tagView({ notes: partitionNotes, materials, edges }),
    relations: relationsView({ notes, edges }),
  }
}

/**
 * Resolve what one chip (or one structural node) focuses.
 *
 * @param {object} view
 * @param {string|null} focusId Group id (`group:…`) or a node id.
 * @returns {{ nodeIds: string[], noteIds: string[] }}
 */
export function focusNodes(view, focusId) {
  const nodes = view?.nodes ?? []
  if (focusId === null || focusId === undefined || focusId === '') {
    return {
      nodeIds: nodes.map((node) => node.id),
      noteIds: nodes.filter((node) => node.kind === 'note').map((node) => node.noteId),
    }
  }
  const group = (view.groups ?? []).find((entry) => entry.id === focusId)
  if (group !== undefined) {
    const memberIds = group.memberNodeIds
    return {
      nodeIds: [...memberIds],
      noteIds: nodes.filter((node) => memberIds.includes(node.id) && node.kind === 'note').map((node) => node.noteId),
    }
  }
  // A structural node (chapter / section): that node plus everything below it.
  const root = nodes.find((node) => node.id === focusId)
  if (root === undefined) return { nodeIds: [], noteIds: [] }
  const scope = new Set([root.id])
  let grew = true
  while (grew) {
    grew = false
    for (const node of nodes) {
      if (scope.has(node.id)) continue
      if (node.parentId !== null && scope.has(node.parentId)) {
        scope.add(node.id)
        grew = true
      }
    }
  }
  return {
    nodeIds: nodes.filter((node) => scope.has(node.id)).map((node) => node.id),
    noteIds: nodes.filter((node) => scope.has(node.id) && node.kind === 'note').map((node) => node.noteId),
  }
}

/* ══════════════════════════════════════════════════════════════════════════
 * 章节图 — the default view
 * ══════════════════════════════════════════════════════════════════════════ */

const naturalChapterOrder = new Intl.Collator('zh', { numeric: true, sensitivity: 'base' })
const numberedChapter = (label) => label.replace(/^第([零一二三四五六七八九十百]+)([章节周讲])$/, (match, number, unit) => {
  const value = chineseToInt(number)
  return value === null ? match : `第${value}${unit}`
})

function chapterTag(note) {
  for (const tag of note.tags ?? []) {
    const segment = tagSegments(tag).find(isChapterTagSegment)
    if (segment !== undefined) return segment
  }
  return null
}

/**
 * 书 → 章 → 节, with notes hanging under the section their page falls in.
 *
 * A section with no notes is still a node (`empty: true`): that is the whole
 * point of the view — you must be able to see which sections are untouched.
 *
 * @param {{
 *   notes: any[],
 *   materials: any[],
 *   outlineFor: (materialId: string) => any,
 *   showEmptyBooks?: boolean,
 * }} input
 * @returns {object}
 */
export function chapterView(input) {
  const notes = input.notes
  const notesByMaterial = new Map()
  const looseNotes = []
  for (const note of notes) {
    const materialId = note.source?.materialId ?? null
    if (materialId === null) {
      looseNotes.push(note)
      continue
    }
    if (!notesByMaterial.has(materialId)) notesByMaterial.set(materialId, [])
    notesByMaterial.get(materialId).push(note)
  }

  // Books to draw: every registered material that has an outline (parsed) plus
  // any material that has notes; a book with none of either is not a graph.
  const books = []
  for (const material of input.materials) {
    const outline = input.outlineFor(material.id)
    const materialNotes = notesByMaterial.get(material.id) ?? []
    if (materialNotes.length === 0 && (input.showEmptyBooks === false || !(outline?.chapters?.length > 0))) continue
    books.push({ material, outline, notes: materialNotes })
    notesByMaterial.delete(material.id)
  }
  for (const [id, notes] of notesByMaterial) {
    books.push({ material: { id, title: id }, outline: null, notes })
  }
  if (looseNotes.length > 0) {
    books.push({ material: null, outline: null, notes: looseNotes })
  }

  const nodes = []
  const edges = []
  const groups = []
  let order = 0
  const pushNode = (node) => {
    nodes.push({ ...node, order })
    order += 1
    return node
  }
  const pushEdge = (from, to, kind) => edges.push({ from, to, kind })
  const groupMembers = new Map()

  const addToGroup = (groupId, nodeId) => {
    if (!groupMembers.has(groupId)) groupMembers.set(groupId, [])
    groupMembers.get(groupId).push(nodeId)
  }

  for (const book of books) {
    const materialId = book.material?.id ?? 'loose'
    const bookLabel = book.material?.title ?? '未登记资料'
    const bookId = `book:${materialId}`
    pushNode({
      id: bookId,
      kind: 'book',
      label: bookLabel,
      sub: book.material?.page_count ? `${book.material.page_count} 页` : '',
      depth: 0,
      parentId: null,
      materialId: book.material?.id ?? null,
      noteCount: book.notes.length,
    })
    // A book's own group holds the root and anything that is not under a
    // chapter (front matter, unknown pages). Every node stays in one group.
    const bookGroupId = `group:book:${materialId}`
    addToGroup(bookGroupId, bookId)

    const outline = book.outline
    const chapters = outline?.chapters ?? []
    if (chapters.length === 0) {
      const buckets = new Map()
      for (const note of book.notes) {
        const key = chapterTag(note)
        if (!buckets.has(key)) buckets.set(key, [])
        buckets.get(key).push(note)
      }
      const keys = [...buckets.keys()].filter((key) => key !== null).sort((a, b) =>
        naturalChapterOrder.compare(numberedChapter(a), numberedChapter(b)) || a.localeCompare(b))
      for (const key of [...keys, null]) {
        const list = buckets.get(key)
        if (!list) continue
        const parentId = key === null ? bookId : `chapter:${materialId}:tag:${encodeURIComponent(key)}`
        const groupId = key === null ? bookGroupId : `group:${parentId}`
        if (key !== null) {
          pushNode({
            id: parentId, kind: 'chapter', label: key, sub: `${list.length} 张 note`, depth: 1,
            parentId: bookId, materialId: book.material?.id ?? null, chapterNumber: key,
            noteCount: list.length, sectionCount: 0, emptySections: 0,
          })
          pushEdge(bookId, parentId, 'contains')
          addToGroup(groupId, parentId)
        }
        for (const note of list.sort(byPageThenId)) {
          const node = pushNode(noteNode(note, { depth: key === null ? 1 : 2, parentId }))
          pushEdge(parentId, node.id, 'holds')
          addToGroup(groupId, node.id)
        }
      }
      continue
    }
    const bucketNotes = { outside: [] }
    const chapterNotes = new Map() // chapterNumber -> notes not in a section
    const sectionNotes = new Map() // sectionId -> notes

    for (const note of book.notes) {
      const located = locatePage(outline, note.source?.page)
      if (located.chapter === null) {
        bucketNotes.outside.push(note)
        continue
      }
      if (located.section === null) {
        if (!chapterNotes.has(located.chapter.number)) chapterNotes.set(located.chapter.number, [])
        chapterNotes.get(located.chapter.number).push(note)
        continue
      }
      if (!sectionNotes.has(located.section.id)) sectionNotes.set(located.section.id, [])
      sectionNotes.get(located.section.id).push(note)
    }

    for (const chapter of chapters) {
      const chapterId = `chapter:${materialId}:${chapter.number}`
      const chapterGroupId = `group:chapter:${materialId}:${chapter.number}`
      const notesHere = chapterNotes.get(chapter.number) ?? []
      const noteCount = [...sectionNotes.entries()]
        .filter(([sectionId]) => chapter.sections.some((section) => section.id === sectionId))
        .reduce((sum, [, list]) => sum + list.length, 0) + notesHere.length
      const emptySections = chapter.sections.filter((section) => (sectionNotes.get(section.id) ?? []).length === 0).length
      pushNode({
        id: chapterId,
        kind: 'chapter',
        label: `第${chapter.number}章 ${chapter.title}`.trim(),
        sub: `${chapter.sections.length} 节 · ${noteCount} note${emptySections > 0 ? ` · ${emptySections} 节空着` : ''}`,
        depth: 1,
        parentId: bookId,
        materialId: book.material?.id ?? null,
        chapterNumber: chapter.number,
        noteCount,
        sectionCount: chapter.sections.length,
        emptySections,
        page: chapter.page,
      })
      pushEdge(bookId, chapterId, 'contains')
      addToGroup(chapterGroupId, chapterId)

      for (const section of chapter.sections) {
        const sectionId = `section:${materialId}:${section.number}`
        const list = (sectionNotes.get(section.id) ?? []).slice().sort(byPageThenId)
        pushNode({
          id: sectionId,
          kind: 'section',
          label: `${section.number} ${section.title}`.trim(),
          sub: list.length === 0 ? '没有 note' : `${list.length} 张 note`,
          depth: 2,
          parentId: chapterId,
          materialId: book.material?.id ?? null,
          chapterNumber: chapter.number,
          sectionNumber: section.number,
          noteCount: list.length,
          empty: list.length === 0,
          page: section.page,
          pageEnd: section.pageEnd,
        })
        pushEdge(chapterId, sectionId, 'section')
        addToGroup(chapterGroupId, sectionId)
        for (const note of list) {
          const noteId = `note:${note.id}`
          pushNode(noteNode(note, { depth: 3, parentId: sectionId, sectionNumber: section.number }))
          pushEdge(sectionId, noteId, 'holds')
          addToGroup(chapterGroupId, noteId)
        }
      }

      // Notes from this chapter whose page fell between sections: they are
      // still in the chapter, so they get a visible 未分节 bucket.
      const stray = (notesHere ?? []).slice().sort(byPageThenId)
      if (stray.length > 0) {
        const bucketId = `bucket:${materialId}:${chapter.number}`
        pushNode({
          id: bucketId,
          kind: 'section',
          label: '未分节',
          sub: `${stray.length} 张 note（页码不在任何一节里）`,
          depth: 2,
          parentId: chapterId,
          materialId: book.material?.id ?? null,
          chapterNumber: chapter.number,
          noteCount: stray.length,
          empty: false,
          bucket: true,
        })
        pushEdge(chapterId, bucketId, 'section')
        addToGroup(chapterGroupId, bucketId)
        for (const note of stray) {
          pushNode(noteNode(note, { depth: 3, parentId: bucketId, sectionNumber: null }))
          pushEdge(bucketId, `note:${note.id}`, 'holds')
          addToGroup(chapterGroupId, `note:${note.id}`)
        }
      }
    }

    if (bucketNotes.outside.length > 0) {
      const bucketId = `bucket:${materialId}:outside`
      pushNode({
        id: bucketId,
        kind: 'section',
        label: '章外',
        sub: `${bucketNotes.outside.length} 张 note（页码不在任何一章里）`,
        depth: 1,
        parentId: bookId,
        materialId: book.material?.id ?? null,
        noteCount: bucketNotes.outside.length,
        empty: false,
        bucket: true,
      })
      pushEdge(bookId, bucketId, 'section')
      addToGroup(bookGroupId, bucketId)
      for (const note of bucketNotes.outside.slice().sort(byPageThenId)) {
        pushNode(noteNode(note, { depth: 2, parentId: bucketId, sectionNumber: null }))
        pushEdge(bucketId, `note:${note.id}`, 'holds')
        addToGroup(bookGroupId, `note:${note.id}`)
      }
    }
  }

  for (const [groupId, memberNodeIds] of groupMembers) {
    const root = nodes.find((node) => node.id === memberNodeIds[0])
    const isBookGroup = groupId.startsWith('group:book:')
    groups.push({
      id: groupId,
      label: isBookGroup ? `${root?.label ?? '整本'} · 整本` : root?.label ?? groupId,
      short: isBookGroup ? '整本' : shortChapterLabel(root),
      kind: isBookGroup ? 'book' : 'chapter',
      memberNodeIds: [...memberNodeIds],
      count: memberNodeIds.length,
      noteCount: memberNodeIds.filter((id) => id.startsWith('note:')).length,
      materialId: root?.materialId ?? null,
      chapterNumber: root?.chapterNumber ?? null,
    })
  }

  const stats = chapterStats(nodes)
  return finish({
    kind: 'chapter',
    label: '章节图',
    nodes,
    edges,
    groups,
    stats,
    defaultGroupId: groups.find((group) => group.kind === 'chapter')?.id ?? groups[0]?.id ?? null,
  })
}

/* ══════════════════════════════════════════════════════════════════════════
 * 标签分组 — 同学科 / 同周 / 同标签
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * Notes grouped by one tag dimension. Each note lands in exactly one group per
 * dimension (primary tag / ISO week / subject), so the chip invariant holds for
 * every dimension without special cases.
 *
 * @param {{ notes: any[], materials: any[] }} input
 * @returns {object}
 */
export function tagView(input) {
  const notes = input.notes
  const edges = Array.isArray(input.edges) ? input.edges : []
  const subjectByMaterial = new Map(input.materials.map((material) => [material.id, material.subject ?? null]))
  const dimensions = TAG_DIMENSIONS.map((dimension) => {
    const buckets = new Map()
    for (const note of notes) {
      const key = tagKey(note, dimension.id, subjectByMaterial)
      if (!buckets.has(key)) buckets.set(key, [])
      buckets.get(key).push(note)
    }
    const keys = [...buckets.keys()].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
    /** @type {any[]} */
    const nodes = []
    const edges = []
    const groups = []
    let order = 0
    for (const key of keys) {
      const list = buckets.get(key).slice().sort(byPageThenId)
      const groupId = `tag:${dimension.id}:${key}`
      const groupNodeId = `tagGroup:${dimension.id}:${key}`
      nodes.push({
        id: groupNodeId,
        kind: 'tagGroup',
        label: tagLabel(dimension.id, key),
        sub: `${list.length} 张 note`,
        depth: 0,
        parentId: null,
        groupKey: key,
        dimension: dimension.id,
        noteCount: list.length,
        order,
      })
      order += 1
      const members = [groupNodeId]
      for (const note of list) {
        nodes.push({ ...noteNode(note, { depth: 1, parentId: groupNodeId }), order })
        order += 1
        edges.push({ from: groupNodeId, to: `note:${note.id}`, kind: 'groups' })
        members.push(`note:${note.id}`)
      }
      groups.push({
        id: groupId,
        label: tagLabel(dimension.id, key),
        short: tagLabel(dimension.id, key),
        kind: 'tag',
        dimension: dimension.id,
        memberNodeIds: members,
        count: members.length,
        noteCount: list.length,
      })
    }
    return finish({
      kind: 'tags',
      dimension: dimension.id,
      label: dimension.label,
      nodes,
      edges,
      groups,
      stats: { notes: notes.length, groups: groups.length },
    })
  })
  // Nested regions (t47) live on the tag dimension: `统计力学/系综/微正则`.
  // Computed once per payload from the same notes/edges the views use.
  const regions = regionView({ notes, edges })
  const noteIdsByRegion = regions.noteIdsByRegion
  const regionBoxes = regionLayout({
    regions: regions.regions.map((region) => ({ ...region, noteIds: noteIdsByRegion[region.id] })),
    noteIdsByRegion,
  })
  const byId = new Map(dimensions.map((entry) => [entry.dimension, entry]))
  const defaultDimension = 'subject'
  return {
    kind: 'tags',
    label: '标签分组',
    // t47: 嵌套区域（tag 斜杠分层，最多三层）。`layout` 是所有层共用的绝对坐标：
    // 同一张 note 在任何层/任何缩放都在同一个位置，缩放只改比例。
    regions,
    regionLayout: regionBoxes,
    dimensions: TAG_DIMENSIONS,
    defaultDimension,
    // The default dimension's shape at the top level, so a caller that ignores
    // `dimensions` still gets a renderable view.
    nodes: byId.get(defaultDimension)?.nodes ?? [],
    edges: byId.get(defaultDimension)?.edges ?? [],
    groups: byId.get(defaultDimension)?.groups ?? [],
    layout: byId.get(defaultDimension)?.layout ?? { width: 0, height: 0, positions: {} },
    stats: { dimensions: dimensions.length, notes: notes.length },
    byDimension: Object.fromEntries(dimensions.map((entry) => [entry.dimension, entry])),
  }
}

/* ══════════════════════════════════════════════════════════════════════════
 * 内容关系 — 模型发现的关系（以及标签线，颜色分开）
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * Notes as nodes, `graph_edges` as edges, coloured by origin (§4.1: 标签线 /
 * 模型发现的线 / 手改的线 三种颜色).
 *
 * Groups = connected components: a note is in exactly one component, so the
 * chips still partition the nodes. A note with no edges is its own component
 * ("独立"), which is honest — it is not related to anything yet.
 *
 * @param {{ notes: any[], edges: any[] }} input
 * @returns {object}
 */
export function relationsView(input) {
  const notes = input.notes
  const byId = new Map(notes.map((note) => [note.id, note]))
  const edges = input.edges.filter((edge) => byId.has(edge.from) && byId.has(edge.to))

  const parent = new Map(notes.map((note) => [note.id, note.id]))
  const find = (id) => {
    let root = id
    while (parent.get(root) !== root) root = parent.get(root)
    while (parent.get(id) !== root) {
      const next = parent.get(id)
      parent.set(id, root)
      id = next
    }
    return root
  }
  const union = (a, b) => {
    const rootA = find(a)
    const rootB = find(b)
    if (rootA !== rootB) parent.set(rootA, rootB)
  }
  for (const edge of edges) union(edge.from, edge.to)

  const components = new Map()
  for (const note of notes) {
    const root = find(note.id)
    if (!components.has(root)) components.set(root, [])
    components.get(root).push(note)
  }
  const componentKeys = [...components.keys()].sort((a, b) => {
    const sizeA = components.get(a).length
    const sizeB = components.get(b).length
    if (sizeA !== sizeB) return sizeB - sizeA
    return a.localeCompare(b)
  })

  const nodes = []
  const groups = []
  let order = 0
  for (const key of componentKeys) {
    const list = components.get(key).slice().sort(byPageThenId)
    const isolated = list.length === 1 && !edges.some((edge) => edge.from === list[0].id || edge.to === list[0].id)
    for (const note of list) {
      const degree = edges.filter((edge) => edge.from === note.id || edge.to === note.id).length
      nodes.push({
        ...noteNode(note, { depth: 0, parentId: null }),
        degree,
        component: key,
        order,
      })
      order += 1
    }
    const groupId = `component:${key}`
    const members = list.map((note) => `note:${note.id}`)
    groups.push({
      id: groupId,
      label: isolated ? `独立 · ${list[0].title}` : `一组 ${list.length} 张`,
      short: isolated ? '独立' : '一组',
      kind: 'component',
      isolated,
      memberNodeIds: members,
      count: members.length,
      noteCount: list.length,
    })
  }

  return finish({
    kind: 'relations',
    label: '内容关系',
    nodes,
    edges: edges.map((edge) => ({
      from: `note:${edge.from}`,
      to: `note:${edge.to}`,
      kind: 'relation',
      origin: edge.origin,
      basis: edge.basis,
    })),
    groups,
    legend: [
      { origin: 'model', label: '模型发现的' },
      { origin: 'tag', label: '按标签连的' },
      { origin: 'user', label: '你手改的' },
    ],
    stats: { notes: notes.length, edges: edges.length, components: groups.length },
  })
}

/* ══════════════════════════════════════════════════════════════════════════
 * helpers
 * ══════════════════════════════════════════════════════════════════════════ */

/**
 * @param {any} note
 * @param {{ depth: number, parentId: string|null, sectionNumber?: string|null }} placement
 * @returns {object}
 */
function noteNode(note, placement) {
  return {
    id: `note:${note.id}`,
    kind: 'note',
    label: note.title,
    sub: [
      note.source?.page ? `P.${note.source.page}` : '',
      note.tags?.length ? note.tags.join('、') : '',
    ].filter(Boolean).join(' · '),
    depth: placement.depth,
    parentId: placement.parentId,
    noteId: note.id,
    page: note.source?.page ?? null,
    rev: note.rev ?? 1,
    tags: note.tags ?? [],
    sectionNumber: placement.sectionNumber ?? null,
  }
}

/**
 * @param {object} view
 * @returns {object} The same view with a deterministic layout attached.
 */
function finish(view) {
  const layout = layoutView(view)
  return { ...view, layout }
}

/**
 * @param {any} note
 * @param {string} dimension
 * @param {Map<string, string|null>} subjectByMaterial
 * @returns {string}
 */
function tagKey(note, dimension, subjectByMaterial) {
  if (dimension === 'tag') return note.tags?.[0] ?? '未打标签'
  if (dimension === 'subject') {
    const materialId = note.source?.materialId ?? null
    return (materialId === null ? null : subjectByMaterial.get(materialId)) ?? note.tags?.[0] ?? '未标学科'
  }
  // week: ISO week of the note's creation instant, deterministic and labelled.
  const created = new Date(note.createdAt ?? note.updatedAt ?? 0)
  if (Number.isNaN(created.getTime())) return '未知周'
  const { year, week } = isoWeek(created)
  return `${year}-W${String(week).padStart(2, '0')}`
}

/**
 * @param {string} dimension
 * @param {string} key
 * @returns {string}
 */
function tagLabel(dimension, key) {
  if (dimension === 'week') {
    const match = key.match(/^(\d{4})-W(\d{2})$/)
    return match === null ? key : `第 ${Number(match[2])} 周（${match[1]}）`
  }
  return key
}

/**
 * @param {Date} date
 * @returns {{ year: number, week: number }}
 */
export function isoWeek(date) {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const day = target.getUTCDay() || 7
  target.setUTCDate(target.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((target - yearStart) / 86400000 + 1) / 7)
  return { year: target.getUTCFullYear(), week }
}

/**
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
function byPageThenId(a, b) {
  const pageA = Number(a.source?.page ?? Number.MAX_SAFE_INTEGER)
  const pageB = Number(b.source?.page ?? Number.MAX_SAFE_INTEGER)
  if (pageA !== pageB) return pageA - pageB
  return String(a.id).localeCompare(String(b.id))
}

/**
 * @param {any} node
 * @returns {string}
 */
function shortChapterLabel(node) {
  if (node === undefined) return ''
  const match = String(node.label ?? '').match(/^第[^章]+章/)
  return match === null ? String(node.label ?? '') : match[0]
}

/**
 * @param {any[]} nodes
 * @returns {object}
 */
function chapterStats(nodes) {
  const chapters = nodes.filter((node) => node.kind === 'chapter')
  const sections = nodes.filter((node) => node.kind === 'section' && node.bucket !== true)
  const emptySections = sections.filter((node) => node.empty === true)
  const notes = nodes.filter((node) => node.kind === 'note')
  return {
    books: nodes.filter((node) => node.kind === 'book').length,
    chapters: chapters.length,
    sections: sections.length,
    emptySections: emptySections.length,
    sectionsWithNotes: sections.length - emptySections.length,
    notes: notes.length,
    emptySectionLabels: emptySections.map((node) => node.label),
  }
}


/* ══════════════════════════════════════════════════════════════════════════
 * 分组维度（t50）— 换分组键，不换渲染
 *
 * 用户 2026-11-08：分区不是"多个视图"，是"换分组键"；章节也只是其中一种。
 * 四种键都产出**同一个形状**：`region{id,label,count,children}` + 区域间跨组
 * 关系 `{from,to,count}`。界面只画一种东西，换 `groupBy` 就是在换"谁是大块"。
 * ══════════════════════════════════════════════════════════════════════════ */

/** 每种维度把 note 归到哪一块：返回 `{ key, label, path? }`，`null` = 未分组。 */
const GROUP_KEY_RESOLVERS = Object.freeze({
  // tag（t52）：**含 `/` 的才是分组 tag**，其余只作检索。多套 `a/b` 空间彼此平等，
  // 一张 note 若同时命中两个分组 tag，**不替用户选**：落未分组并单独报（t52 回退）。
  tag: (note) => {
    const tags = Array.isArray(note.tags) ? note.tags.map(String) : []
    const memberships = []
    const searchOnly = []
    for (const tag of tags) {
      const segments = tagSegments(tag)
      if (segments.length === 0) continue
      if (!tag.includes('/') || segments.length < 2) {
        searchOnly.push(tag)
        continue
      }
      memberships.push({ key: segments.join('/'), label: segments[segments.length - 1], path: segments })
    }
    if (memberships.length === 0) return { memberships: [], searchOnly }
    return { memberships, searchOnly }
  },
  material: (note, context) => {
    const materialId = note.source?.materialId ?? null
    if (materialId === null || materialId === '') return null
    const material = context.materialsById.get(materialId)
    return { memberships: [{ key: materialId, label: material?.title ?? materialId }], searchOnly: [] }
  },
  order: (note, context) => {
    const materialId = note.source?.materialId ?? null
    if (materialId === null) return null
    const material = context.materialsById.get(materialId)
    const label = material?.order_label ?? (material?.order_key === null || material?.order_key === undefined
      ? null
      : String(material.order_key))
    if (label === null || label === '') return null
    return { memberships: [{ key: materialId, label }], searchOnly: [] }
  },
})

/**
 * Partition the drawn notes by one key, then aggregate the edges between regions.
 *
 * @param {{
 *   notes: any[],
 *   edges: { from: string, to: string }[],
 *   materials?: any[],
 *   outlines?: Map<string, any> | Record<string, any>,
 *   chapter?: object,
 *   groupBy?: string,
 * }} input
 * @returns {{
 *   groupBy: string,
 *   dimensions: string[],
 *   regions: { id: string, label: string, count: number, children: string[], notes: string[], level: number, parentId: string|null, ungrouped: boolean }[],
 *   relations: { from: string, to: string, count: number }[],
 *   counts: { regions: number, notes: number, groupedNotes: number, ungroupedNotes: number, relations: number, relationEdges: number },
 *   ungrouped: { id: string, label: string, count: number, noteIds: string[] },
 *   note: string,
 * }}
 */
/**
 * 每个维度的**根层名字**（t104）。
 *
 * 用户 2026-11-08：「确切来说是按照数据走」「按知识点是死的固定的」。
 * 所以按钮上的字不能由前端写死，得由 Host 按该维度第一层区域的实际 label 给：
 * tag 取 tag 第一段、资料取书名、章节取书名（章节树的根）、顺序取顺序标签。
 *
 * 根名怎么算：拿这一维的每条 note 求归属（`GROUP_KEY_RESOLVERS`），
 * 取归属路径的第一段／其实例 label；多归或未归的 note 与区域一致地跳过。
 *
 * @param {string} dimension
 * @param {{ notes: any[], context: any, spaceFilter: string|null }} input
 * @returns {{ root: string, rootCount: number, roots: string[], text: string }}
 */
export function dimensionRootLabel(dimension, input) {
  const resolver = GROUP_KEY_RESOLVERS[dimension]
  if (dimension === 'chapter') {
    return rootLabel(input.context.chapter.nodes.filter((node) => node.kind === 'book' && node.noteCount > 0).map((node) => node.label))
  }
  const roots = new Set()
  if (typeof resolver === 'function') {
    for (const note of input.notes) {
      const resolved = resolver(note, input.context)
      let memberships = resolved?.memberships ?? []
      if (dimension === 'tag' && input.spaceFilter !== null) {
        memberships = memberships.filter((membership) => (membership.path?.[0] ?? membership.key.split('/')[0]) === input.spaceFilter)
      }
      if (memberships.length !== 1) continue
      const membership = memberships[0]
      const root = membership.path?.[0] ?? membership.label ?? String(membership.key).split('/')[0]
      if (typeof root === 'string' && root !== '' && root !== UNGROUPED_LABEL) roots.add(root)
    }
  }
  return rootLabel(roots)
}

function rootLabel(roots) {
  const sorted = [...new Set(roots)].sort((a, b) => a.localeCompare(b, 'zh'))
  const root = sorted[0] ?? UNGROUPED_LABEL
  const rootCount = sorted.length
  // 多根给「首根 等 N 个」，单根只写名字，零根写「未分组」——全部来自数据。
  const text = rootCount === 0 ? UNGROUPED_LABEL : rootCount === 1 ? root : `${root} 等 ${rootCount} 个`
  return { root, rootCount, roots: sorted, text }
}

export function groupingView(input) {
  const groupBy = parseGroupBy(input.groupBy)
  const notes = Array.isArray(input.notes) ? input.notes : []
  const edges = Array.isArray(input.edges) ? input.edges : []
  const materials = Array.isArray(input.materials) ? input.materials : []
  const outlines = input.outlines instanceof Map
    ? input.outlines
    : new Map(Object.entries(input.outlines ?? {}))
  const chapter = input.chapter ?? chapterView({ notes, materials, outlineFor: (id) => outlines.get(id) ?? null })
  const context = { materialsById: new Map(materials.map((material) => [material.id, material])), chapter }
  // 一套 tag 空间 = 一个第一段命名空间（`统计力学/…` 与 `复习/…` 各一套），`space` 切一套。
  const spaceFilter = typeof input.space === 'string' && input.space.trim() !== '' ? input.space.trim() : null

  /** @type {Map<string, any>} */
  const regions = new Map()
  /** note id → its region (one note, one region — 用户：图上只出现一次） */
  const noteRegion = new Map()
  const ungroupedNotes = []
  const searchOnlyTags = new Set()
  /** 一张 note 同时命中两个分组 tag：不替用户选，落未分组并单独报。 */
  const multiTagNotes = []

  const ensureRegion = (key, label, level = 1, parentId = null) => {
    const id = `region:${groupBy}:${key}`
    if (!regions.has(id)) {
      regions.set(id, { id, label, level, parentId, children: [], notes: [], ungrouped: false })
    }
    return regions.get(id)
  }

  const placeMembership = (note, membership) => {
    const segments = Array.isArray(membership.path) && membership.path.length > 1
      ? membership.path
      : null
    if (segments === null) {
      const leaf = ensureRegion(membership.key, membership.label)
      leaf.notes.push(note.id)
      return leaf
    }
    let parentId = null
    let leaf = null
    for (const [index, segment] of segments.entries()) {
      const region = ensureRegion(segments.slice(0, index + 1).join('/'), segment, index + 1, parentId)
      if (parentId !== null && !regions.get(parentId).children.includes(region.id)) regions.get(parentId).children.push(region.id)
      parentId = region.id
      leaf = region
    }
    leaf.notes.push(note.id)
    return leaf
  }

  // The same Host tree supplies both the legacy chapter view and its partition.
  // IDs and empty sections come from that tree, even for books with the same title.
  if (groupBy === 'chapter') {
    const keyOf = (id) => `region:chapter:${id}`
    for (const node of chapter.nodes) {
      const parent = regions.get(keyOf(node.parentId))
      if (node.kind === 'note') {
        parent.notes.push(node.noteId)
        noteRegion.set(node.noteId, parent.id)
      } else {
        const region = ensureRegion(node.id, node.label, (parent?.level ?? 0) + 1, parent?.id ?? null)
        parent?.children.push(region.id)
      }
    }
  }
  for (const note of groupBy === 'chapter' ? [] : notes) {
    const resolved = GROUP_KEY_RESOLVERS[groupBy](note, context)
    for (const tag of resolved?.searchOnly ?? []) searchOnlyTags.add(tag)
    let memberships = resolved?.memberships ?? []
    // `space` 只对 tag 有意义：切到一套空间后，别的空间的 tag 不参与判断。
    if (groupBy === 'tag' && spaceFilter !== null) {
      memberships = memberships.filter((membership) => (membership.path?.[0] ?? membership.key.split('/')[0]) === spaceFilter)
    }
    if (memberships.length === 0) {
      ungroupedNotes.push(note.id)
      noteRegion.set(note.id, null)
      continue
    }
    if (memberships.length > 1) {
      // 不替用户选，也不重复画：两张 tag 都列出来，让他自己挑一个。
      multiTagNotes.push({
        id: note.id,
        tags: memberships.map((membership) => membership.path?.join('/') ?? membership.key).sort(),
        inSpace: groupBy === 'tag' ? (memberships[0].path?.[0] ?? null) : null,
        message: `这张同时在「${memberships.map((membership) => membership.path?.join('/') ?? membership.key).join('」和「')}」下，选一个`,
      })
      ungroupedNotes.push(note.id)
      noteRegion.set(note.id, null)
      continue
    }
    const leaf = placeMembership(note, memberships[0])
    noteRegion.set(note.id, leaf.id)
  }

  if (ungroupedNotes.length > 0) {
    const ungrouped = ensureRegion('ungrouped', '未分组')
    ungrouped.ungrouped = true
    ungrouped.notes = ungroupedNotes.slice().sort()
    for (const id of ungroupedNotes) noteRegion.set(id, ungrouped.id)
  }

  const countOf = (id) => {
    const region = regions.get(id)
    let total = region.notes.length
    for (const child of region.children) total += countOf(child)
    return total
  }

  // Cross-region relations, real counts from the edge table.
  const counts = new Map()
  let relationEdges = 0
  let insideEdges = 0
  for (const edge of edges) {
    const from = noteRegion.get(edge.from) ?? null
    const to = noteRegion.get(edge.to) ?? null
    if (from === null || to === null) continue
    if (from === to) {
      insideEdges += 1
      continue
    }
    relationEdges += 1
    const key = `${from}→${to}`
    const entry = counts.get(key) ?? { from, to, count: 0 }
    entry.count += 1
    counts.set(key, entry)
  }
  const relations = [...counts.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  const list = [...regions.values()]
    .map((region) => ({
      id: region.id,
      label: region.label,
      level: region.level,
      parentId: region.parentId,
      children: groupBy === 'chapter' ? region.children : region.children.slice().sort(),
      count: countOf(region.id),
      notes: groupBy === 'chapter' ? region.notes : region.notes.slice().sort(),
      ungrouped: region.ungrouped,
    }))

  if (groupBy !== 'chapter') list.sort((a, b) => a.id.localeCompare(b.id))

  const groupedNotes = notes.length - ungroupedNotes.length
  const ungroupedRegion = list.find((region) => region.ungrouped)
  // 朴素口径：图上每个位置就是一张 note，两者必须相等。
  const noteCount = list.reduce((sum, region) => sum + region.notes.length, 0)
  const spaces = groupBy === 'tag' ? buildSpaces(list) : []
  const scopeNote = spaceFilter === null ? '' : `只画「${spaceFilter}」这一套 tag。`
  // 每个维度各自的根层名字（t104）：前端只渲染这里的 text，不再自己写死文案。
  const dimensionLabels = Object.fromEntries(
    GRAPH_GROUP_BY.map((dimension) => [
      dimension,
      dimensionRootLabel(dimension, { notes, context, spaceFilter: dimension === 'tag' ? spaceFilter : null }),
    ]),
  )
  return {
    groupBy,
    dimensions: [...GRAPH_GROUP_BY],
    dimensionLabels,
    spaces,
    space: spaceFilter,
    regions: list,
    relations,
    counts: {
      regions: list.length,
      noteCount,
      uniqueNotes: notes.length,
      multiTagNotes: multiTagNotes.length,
      groupedNotes,
      ungroupedNotes: ungroupedNotes.length,
      relations: relations.length,
      relationEdges,
      insideEdges,
    },
    // 一张 note 同时命中两个分组 tag：列出来让用户自己选，别替他判断。
    multiTagNotes,
    ungrouped: {
      id: ungroupedRegion?.id ?? null,
      label: '未分组',
      count: ungroupedNotes.length,
      noteIds: ungroupedNotes.slice().sort(),
      hint: '给这张 note 打一个带 `/` 的 tag（如「统计力学/系综」）就会上图；不带 `/` 的 tag 只用于检索。',
    },
    searchOnlyTags: [...searchOnlyTags].sort(),
    note: `按「${{ tag: '知识点', material: '资料', chapter: '章节', order: '顺序位' }[groupBy]}」分成 ${list.length} 块`
      + `（图上 ${noteCount} 张 = 唯一 ${notes.length} 张；${ungroupedNotes.length} 张未分组`
      + `${multiTagNotes.length > 0 ? `，其中 ${multiTagNotes.length} 张有两个分组 tag 待你选` : ''}`
      + `，${relationEdges} 条跨块关系）。${scopeNote}`,
  }
}

/**
 * 把 tag 区域按第一段命名空间分组：`统计力学/…` 与 `复习/…` 是两套可切的维度。
 *
 * @param {{ id: string, label: string, count: number, level: number, ungrouped?: boolean }[]} regions
 * @returns {{ id: string, label: string, regionIds: string[], noteCount: number }[]}
 */
function buildSpaces(regions) {
  const bySpace = new Map()
  for (const region of regions) {
    if (region.ungrouped === true) continue
    const space = region.id.slice('region:tag:'.length).split('/')[0]
    if (!bySpace.has(space)) bySpace.set(space, { id: `tag:${space}`, label: space, regionIds: [], noteCount: 0 })
    bySpace.get(space).regionIds.push(region.id)
  }
  return [...bySpace.values()]
    .map((entry) => ({
      id: entry.id,
      label: entry.label,
      regionIds: entry.regionIds.slice().sort(),
      noteCount: regions
        .filter((region) => entry.regionIds.includes(region.id) && region.level === 1)
        .reduce((sum, region) => sum + region.count, 0),
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

/**
 * 把 tag 区域按第一段命名空间分组：`统计力学/…` 与 `复习/…` 是两套可切的维度。
 *
 * @param {{ id: string, label: string, count: number, level: number }[]} regions
 * @param {Map<string, string[]>} noteRegions
 * @returns {{ id: string, label: string, regionIds: string[], noteCount: number }[]}
 */

/* ══════════════════════════════════════════════════════════════════════════
 * 区域嵌套（t47）— tag 斜杠分层，最多三层
 *
 * 设计 §4.1.2.2：`统计力学/系综/微正则` 的父子关系由**前缀**得出，不新建层级
 * 表；远景只画第 1 层，放大逐层剥开，再放大才出 note 点；跨区域关系在每一层都
 * 聚合成粗线并报「组内 N · 图外 M」；「未分类」永远是最外层一块；超过三层或
 * 出现多父**明确拒绝并说明原因**，不静默压平；布局与层级无关（缩放只改比例）。
 * ══════════════════════════════════════════════════════════════════════════ */

/** How deep regions may nest. A fourth level means "split the material instead". */

/** The label of the bucket for notes that carry no usable tag. */
export const UNCLASSIFIED_TAG = '未分类'

/**
 * Which level is visible at which zoom, and when note dots appear.
 *
 * The last entry is "beyond level 3": only then are individual notes drawn
 * (design: 再放大才出 note 点). Thresholds are exclusive upper bounds on zoom.
 */
export const REGION_ZOOM_TIERS = Object.freeze([
  { level: 1, label: '第 1 层（学科 / 大类）', showsNotes: false, upToZoom: 0.75 },
  { level: 2, label: '第 2 层（主题）', showsNotes: false, upToZoom: 1.4 },
  { level: 3, label: '第 3 层（概念）', showsNotes: false, upToZoom: 2.0 },
  { level: 4, label: 'note 点', showsNotes: true, upToZoom: null },
])

/** Thrown when a tag path or an override breaks the nesting rules. */
export class TagHierarchyError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {object} [detail]
   */
  constructor(message, code, detail = {}) {
    super(message)
    this.name = 'TagHierarchyError'
    this.code = code
    Object.assign(this, detail)
  }
}

/**
 * Validate one tag and return its path. Throws on depth > 3.
 *
 * @param {string} tag
 * @param {{ overrides?: Record<string, string> }} [options]
 * @returns {{ tag: string, segments: string[], levels: string[] }}
 */
export function tagPath(tag, options = {}) {
  const segments = tagSegments(tag)
  if (segments.length === 0) throw new TagHierarchyError(`空 tag：${JSON.stringify(tag)}`, 'empty-tag')
  const levels = segments.map((_, index) => segments.slice(0, index + 1).join('/'))
  const override = options.overrides?.[tag]
  if (override !== undefined) {
    const expectedParent = segments.length === 1 ? null : segments.slice(0, -1).join('/')
    if (segments.length === 1) {
      throw new TagHierarchyError(`tag「${tag}」是第一层，不能挂到「${override}」下面`, 'multi-parent', { tag, override })
    }
    if (override !== expectedParent) {
      throw new TagHierarchyError(
        `tag「${tag}」的父只能是前缀「${expectedParent}」，不能再有第二个父「${override}」——多父会让「这张 note 到底属于哪块」没法回答`,
        'multi-parent',
        { tag, override, expectedParent },
      )
    }
  }
  return { tag: segments.join('/'), segments, levels }
}

/**
 * Build the region tree from notes.
 *
 * Each note contributes one path: its primary tag (`tags[0]`). A note with no tag
 * (or a rejected tag) joins 未分类, which is always a top-level region.
 *
 * @param {{ id: string, tags?: string[], title?: string }[]} notes
 * @param {{ overrides?: Record<string, string> }} [options]
 * @returns {{
 *   roots: string[],
 *   regions: Map<string, object>,
 *   unclassified: string[],
 *   violations: object[],
 *   depthByRegion: Map<string, number>,
 * }}
 */
export function buildRegionTree(notes, options = {}) {
  const regions = new Map()
  const unclassified = []
  const violations = []
  const depthByRegion = new Map()

  const ensure = (path) => {
    const segments = path.split('/')
    const level = segments.length
    if (!regions.has(path)) {
      const parentPath = level === 1 ? null : segments.slice(0, -1).join('/')
      regions.set(path, {
        id: `region:${path}`,
        path,
        label: segments[level - 1],
        fullLabel: path,
        level,
        parentId: parentPath === null ? null : `region:${parentPath}`,
        childIds: [],
        noteIds: [],
        insideRelations: 0,
        outsideRelations: 0,
      })
      depthByRegion.set(path, level)
    }
    return regions.get(path)
  }

  for (const note of notes) {
    // t52 的唯一判法：只有含 `/` 的 tag 才是分组；裸 tag 只作检索，不上图。
    const primary = Array.isArray(note.tags)
      ? note.tags.map(String).find((tag) => tag.includes('/') && tagSegments(tag).length > 1)
      : undefined
    const tag = primary ?? ''
    let parsed = null
    if (tag === '') {
      unclassified.push(note.id)
      continue
    }
    try {
      parsed = tagPath(tag, options)
    } catch (error) {
      // Not silently flattened: the tag is excluded, its notes are counted and
      // the reason is reported.
      violations.push({
        code: error.code ?? 'bad-tag',
        tag,
        message: error.message,
        noteIds: [note.id],
      })
      unclassified.push(note.id)
      continue
    }
    // Register every ancestor so an inner region always has its parent box.
    let leaf = null
    for (const levelPath of parsed.levels) leaf = ensure(levelPath)
    leaf.noteIds.push(note.id)
  }

  // Parents must list their children in a deterministic order.
  for (const region of regions.values()) {
    if (region.parentId === null) continue
    const parent = regions.get(region.parentId.slice('region:'.length))
    if (parent !== undefined) parent.childIds.push(region.id)
  }
  for (const region of regions.values()) region.childIds.sort()

  // 「未分类」is a real region too — otherwise its notes would have no position
  // and the UI would have to invent a box. It is created with no parent, so it can
  // never be nested inside someone else's region.
  if (unclassified.length > 0) {
    regions.set(UNCLASSIFIED_TAG, {
      id: `region:${UNCLASSIFIED_TAG}`,
      path: UNCLASSIFIED_TAG,
      label: UNCLASSIFIED_TAG,
      fullLabel: UNCLASSIFIED_TAG,
      level: 1,
      parentId: null,
      childIds: [],
      noteIds: unclassified.slice().sort(),
      insideRelations: 0,
      outsideRelations: 0,
    })
  }
  const roots = [...regions.values()]
    .filter((region) => region.parentId === null)
    .map((region) => region.id)
    .sort()
  const noteIdsByRegion = {}
  for (const region of regions.values()) noteIdsByRegion[region.id] = region.noteIds.slice().sort()
  return { roots, regions, unclassified, violations, depthByRegion, noteIdsByRegion }
}

/**
 * Aggregate note↔note relations into region↔region lines **at one level**.
 *
 * A note that is shallower than `level` stays in its own deepest region, so no
 * relation is ever lost by zooming (design rule 4): at level 1 every inner region
 * rolls up into its top-level ancestor.
 *
 * @param {object} tree `buildRegionTree()` result.
 * @param {{ from: string, to: string }[]} edges
 * @param {number} level 1…3
 * @returns {{ relations: { from: string, to: string, count: number, level: number }[], inside: Map<string, number>, outside: Map<string, number> }}
 */
export function aggregateRegionRelations(tree, edges, level) {
  /** The region of one note at `level` (its deepest ancestor, capped). */
  const regionOf = (noteId) => {
    for (const region of tree.regions.values()) {
      if (region.noteIds.includes(noteId)) {
        const segments = region.path.split('/').slice(0, level)
        return `region:${segments.join('/')}`
      }
    }
    return null
  }
  const counts = new Map()
  const inside = new Map()
  const outside = new Map()
  for (const edge of edges) {
    const from = regionOf(edge.from)
    const to = regionOf(edge.to)
    if (from === null || to === null) continue
    if (from === to) {
      inside.set(from, (inside.get(from) ?? 0) + 1)
      continue
    }
    for (const [a, b] of [[from, to], [to, from]]) {
      outside.set(a, (outside.get(a) ?? 0) + 1)
    }
    const key = `${from}>${to}`
    const entry = counts.get(key) ?? { from, to, count: 0, level }
    entry.count += 1
    counts.set(key, entry)
  }
  const relations = [...counts.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  return { relations, inside, outside }
}

/**
 * Zoom tiers for `maxLevel` levels: the three documented ones keep their
 * thresholds, deeper levels extend the same progression, and note dots come last.
 *
 * @param {number} maxLevel
 * @returns {{ level: number, label: string, showsNotes: boolean, upToZoom: number|null }[]}
 */
export function regionZoomTiers(maxLevel) {
  const tiers = []
  for (let level = 1; level <= maxLevel; level += 1) {
    // Only the region tiers count: the last entry of the constant is 「note 点」.
    const known = REGION_ZOOM_TIERS.find((tier) => tier.level === level && tier.showsNotes === false)
    if (known !== undefined) {
      tiers.push({ ...known })
      continue
    }
    tiers.push({
      level,
      label: `第 ${level} 层`,
      showsNotes: false,
      upToZoom: 2 + (level - 3) * 0.6,
    })
  }
  tiers.push({ level: maxLevel + 1, label: 'note 点', showsNotes: true, upToZoom: null })
  return tiers
}

/**
 * The whole nested-region view: per-level projections, relations and the tier map.
 *
 * @param {{ notes: any[], edges: { from: string, to: string }[], overrides?: Record<string, string> }} input
 * @returns {object}
 */
export function regionView(input) {
  const tree = buildRegionTree(input.notes, { overrides: input.overrides })
  const edges = input.edges ?? []
  const noteIds = new Set(input.notes.map((note) => note.id))

  const levels = []
  // 有几层就画几层（t52：层数上限是多余特判，删掉）。
  const maxLevel = Math.max(1, ...[...tree.regions.values()].map((region) => region.level))
  for (let level = 1; level <= maxLevel; level += 1) {
    const regions = [...tree.regions.values()]
      .filter((region) => region.level === level)
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((region) => {
        const { relations, inside, outside } = aggregateRegionRelations(tree, edges, level)
        const ownInside = inside.get(region.id) ?? 0
        const ownOutside = outside.get(region.id) ?? 0
        return {
          id: region.id,
          path: region.path,
          label: region.label,
          level,
          parentId: region.parentId,
          childIds: region.childIds.slice(),
          childCount: region.childIds.length,
          // Cumulative: how many notes live in this subtree.
          noteCount: countNotesUnder(tree, region),
          // Direct notes (only nodes at their deepest level have any).
          directNoteCount: region.noteIds.length,
          insideRelations: ownInside,
          outsideRelations: ownOutside,
          relationsNote: `组内关系 ${ownInside} 条 · 通向图外 ${ownOutside} 条`,
          isUnclassified: region.path === UNCLASSIFIED_TAG,
        }
      })
    const { relations } = aggregateRegionRelations(tree, edges, level)
    levels.push({
      level,
      label: REGION_ZOOM_TIERS.find((tier) => tier.level === level)?.label ?? `第 ${level} 层`,
      showsNotes: false,
      regions,
      regionCount: regions.length,
      noteNodesVisible: false,
      relations,
      relationCount: relations.reduce((sum, relation) => sum + relation.count, 0),
    })
  }

  const unclassifiedNoteCount = tree.unclassified.length
  return {
    maxDepth: maxLevel,
    zoom: {
      tiers: regionZoomTiers(maxLevel),
      note: '层数与缩放档位一一对应：远景只画第 1 层区域，放大逐层露出第 2、3 层，再放大才出 note 点（阈值见 tiers，客户端读它，不再自己发明）。',
    },
    levels,
    regions: [...tree.regions.values()].map((region) => ({
      id: region.id,
      path: region.path,
      label: region.label,
      level: region.level,
      parentId: region.parentId,
      childIds: region.childIds.slice(),
      noteCount: countNotesUnder(tree, region),
    })),
    unclassified: {
      id: `region:${UNCLASSIFIED_TAG}`,
      label: UNCLASSIFIED_TAG,
      level: 1,
      noteIds: tree.unclassified.slice().sort(),
      noteCount: unclassifiedNoteCount,
      // Always outermost: it has no parent, and is never nested into someone else.
      parentId: null,
      isTopLevel: true,
      note: unclassifiedNoteCount === 0
        ? '没有未分类的笔记。'
        : `${unclassifiedNoteCount} 张笔记没有可用的 tag，固定放在最外层的「${UNCLASSIFIED_TAG}」，不会塞进别人的区域。`,
    },
    noteIdsByRegion: tree.noteIdsByRegion,
    hierarchy: {
      maxDepth: maxLevel,
      violations: tree.violations,
      violationsNote: tree.violations.length === 0
        ? '没有超过三层或出现多父的 tag。'
        : `${tree.violations.length} 个 tag 被拒绝（见 violations，附原因与受影响的 note），它们的笔记落在「${UNCLASSIFIED_TAG}」，没有被静默压平。`,
      noteCount: noteIds.size,
    },
  }
}

/**
 * How many notes live in one region and everything under it.
 *
 * @param {ReturnType<typeof buildRegionTree>} tree
 * @param {object} region
 * @returns {number}
 */
function countNotesUnder(tree, region) {
  let total = region.noteIds.length
  for (const childId of region.childIds) {
    const child = tree.regions.get(childId.slice('region:'.length))
    if (child !== undefined) total += countNotesUnder(tree, child)
  }
  return total
}
