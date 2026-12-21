/** Read-only study context. Relationships are evidence for planning, never grades. */
import { ACTIVE_RELATIONS, MANUAL_BASIS } from './graph-edges.js'
import { DEFAULT_FIND_LIMIT, isChapterTagSegment, parseJsonArray } from './notes.js'

function edgesFor(db, ids, both) {
  if (!ids.length) return []
  return db.prepare(`WITH selected AS (SELECT value FROM json_each(?))
    SELECT from_note AS "from", to_note AS "to", relation, evidence FROM graph_edges
    WHERE basis = ? AND (from_note IN selected ${both ? 'AND' : 'OR'} to_note IN selected)
    ORDER BY id`).all(JSON.stringify(ids), MANUAL_BASIS).filter(e => ACTIVE_RELATIONS.includes(e.relation))
}

/**
 * A queue limit only selects the main exercise. A direct prerequisite can
 * supply context even when it is not due. Never expand into the next hop or
 * pass a peer's body, review state or source paths along with the link.
 */
export function quizLinks(db, noteId) {
  const edges = edgesFor(db, [noteId], false)
  if (!edges.length) return []
  const peer = edge => edge.from === noteId ? edge.to : edge.from
  const titles = new Map(db.prepare('SELECT id, title FROM notes WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(edges.map(peer))).map(row => [row.id, row.title]))
  return edges.map(edge => ({ ...edge, title: titles.get(peer(edge)) }))
}

const fold = text => text.normalize('NFKC').toLowerCase().trim()

/** Only search when the caller supplies a concept or a note. Return one hop, not a component. */
export function studyContext(db, { concepts, anchorNoteId }) {
  const terms = [...new Set((Array.isArray(concepts) ? concepts : [])
    .filter(t => typeof t === 'string').map(fold).filter(Boolean))]
  const id = String(anchorNoteId ?? '').trim()
  if (!db || (!terms.length && !id)) return undefined
  const neighbors = new Map(edgesFor(db, id ? [id] : [], false)
    .map(e => [e.from === id ? e.to : e.from, e]))
  const rows = db.prepare(`SELECT n.id, n.title, n.tags, n.body, n.source_page, r.reviews, r.last_grade
    FROM notes n LEFT JOIN review_state r ON r.note_id = n.id
    ${terms.length ? '' : 'WHERE n.id IN (SELECT value FROM json_each(?))'}
    ORDER BY n.updated_at DESC, n.id`)
  const matches = []
  for (const row of rows.iterate(...(terms.length ? [] : [JSON.stringify([id, ...neighbors.keys()])]))) {
    const heading = fold(row.title + ' ' + row.tags)
    const named = terms.filter(term => heading.includes(term))
    const edge = neighbors.get(row.id)
    // Avoid splitting every paragraph of unrelated notes in a large library.
    if (row.id !== id && !edge && !named.length) {
      const body = fold(row.body)
      if (!terms.some(term => body.includes(term))) continue
    }
    const lines = row.body.trim().split(/\n+|(?<=[。！？])/u)
    const hit = terms.length && lines.find(line => {
      const text = fold(line)
      return terms.some(term => text.includes(term))
    })
    const tags = parseJsonArray(row.tags)
    const course = tags.map(tag => tag.split('/')[0]).find(root => root !== '章节' && !isChapterTagSegment(root))
    // DSH rejects the entire tool result if JSON would discard an undefined field.
    matches.push({
      noteId: row.id, title: row.title, ...(course ? { course } : {}), page: row.source_page,
      excerpt: (hit || lines[0]).trim(), reviews: row.reviews, lastGrade: row.last_grade,
      ...(edge ? { edge: { ...edge } } : {}), named: named.length,
    })
  }
  // Preserve the anchor and all direct neighbors. Interleave the remaining hits by course.
  const direct = matches.filter(m => m.noteId === id || m.edge)
  const buckets = new Map()
  for (const m of matches.filter(m => m.noteId !== id && !m.edge).sort((a, b) => b.named - a.named)) {
    if (!buckets.has(m.course)) buckets.set(m.course, [])
    buckets.get(m.course).push(m)
  }
  const extra = []
  for (let i = 0; extra.length < DEFAULT_FIND_LIMIT && buckets.size; i++) {
    for (const [course, group] of buckets) {
      if (!group[i]) buckets.delete(course)
      else if (extra.length < DEFAULT_FIND_LIMIT) extra.push(group[i])
    }
  }
  return { total: matches.length, notes: direct.concat(extra), truncated: extra.length + direct.length < matches.length }
}

/** Read the scoped graph once. The preview exposes only its own edges and tag hints. */
export function jointCandidates(db, notes, ids) {
  const edges = ids.length < 2 ? [] : edgesFor(db, ids, true)
  const visible = new Set(notes.map(n => n.noteId))
  const candidates = edges.filter(e => visible.has(e.from) && visible.has(e.to))
  const groups = new Map()
  for (const note of notes) {
    for (const tag of note.tags) {
      const parts = tag.split('/').map(s => s.trim()).filter(Boolean)
      const leaf = parts.at(-1)
      if (parts.length < 2 || parts[0] === '章节' || isChapterTagSegment(leaf)) continue
      if (!groups.has(leaf)) groups.set(leaf, new Set())
      groups.get(leaf).add(note.noteId)
    }
  }
  for (const [leaf, members] of groups) {
    if (members.size > 1) candidates.push({ leaf, members: [...members] })
  }
  return { edges, candidates }
}

/**
 * Optional, after the answer. Only report evidence the caller actually supplied.
 * A shared piece of reasoning may support multiple skills. No required solution path.
 */
export function auditPractice(notes, coverage) {
  const due = new Set(notes.map(n => n.noteId))
  const byNote = new Map()
  for (const item of coverage) {
    if (!due.has(item?.noteId)) continue
    const skill = String(item.skill ?? '').trim()
    if (!skill) continue
    if (!byNote.has(item.noteId)) byNote.set(item.noteId, new Map())
    const skills = byNote.get(item.noteId)
    const evidence = String(item.evidence ?? '').trim()
    skills.set(skill, [skills.get(skill), evidence].filter(Boolean).join('、'))
  }
  return notes.map(({ noteId }) => {
    const items = [...(byNote.get(noteId) ?? [])]
    return {
      noteId,
      supported: items.filter(([, evidence]) => evidence).map(([skill, evidence]) => ({ skill, evidence })),
      pending: items.filter(([, evidence]) => !evidence).map(([skill]) => skill),
    }
  })
}
