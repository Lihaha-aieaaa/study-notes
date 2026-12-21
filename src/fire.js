/** FIRe only changes the practice list. The FSRS ledger is always authoritative. */
import { addDays, GRADES } from './fsrs.js'
import { readPracticeGaps, recordEvent } from './notes.js'
import { previewGrades } from './review-log.js'

const PREFIX = 'fire:'
const SKIP = '有遗漏，先不计入'
const ALL = '以下各项都独立做对了'

// These are reading suggestions, never assertions of coverage. Use only
// directed, one-hop evidence. Preserve all other links for the model to inspect.
export function planExercises(notes, candidates, budget) {
  const due = new Map(notes.map((n, order) => [n.noteId, { ...n, order }]))
  const pairs = []
  for (const edge of candidates) {
    if (edge.relation !== 'prerequisite' && edge.relation !== 'derivation') continue
    const from = due.get(edge.from)
    const to = due.get(edge.to)
    if (!from || !to) continue
    // The primary self-rating goes to the main task. A previously practised
    // substep can be completed on either side without reversing the graph.
    const [main, peer] = to.focus && !from.focus ? [from, to] : [to, from]
    const gaps = [peer, main].filter(n => n.focus).map(n => ({ noteId: n.noteId, remaining: n.focus.remaining }))
    pairs.push({ main, peer, edge, gaps })
  }
  // Reuse work that can close a gap. With no such opportunity keep due
  // order. A derivation provides stronger guidance than a broad prerequisite.
  const priority = p => p.gaps.length ? (p.edge.relation === 'derivation' ? 0 : 1) : 2
  pairs.sort((a, b) => priority(a) - priority(b)
    || b.gaps.length - a.gaps.length
    // A due note can be the input or the result. Prefer a direct derivation
    // around the same earliest note without jumping past older work.
    || Math.min(a.main.order, a.peer.order) - Math.min(b.main.order, b.peer.order)
    || Number(b.edge.relation === 'derivation') - Number(a.edge.relation === 'derivation')
    || a.main.order - b.main.order || a.peer.order - b.peer.order)
  const used = new Set()
  const choices = []
  for (const { main, peer, edge, gaps } of pairs) {
    if (used.has(main.noteId) || used.has(peer.noteId)) continue
    used.add(main.noteId)
    used.add(peer.noteId)
    const { from, to, relation } = edge
    choices.push({ noteId: main.noteId, related: [peer.noteId], from, to, relation, gaps })
    if (choices.length === (budget ?? 1)) break
  }
  const [suggestion, ...more] = choices
  // A lone leftover is an optional separate question. Its size and suitability
  // are judgements for the teacher. Never attach it to the joint receipt.
  const extra = (budget !== 1 || !suggestion)
    && notes.find(n => !used.has(n.noteId) && n.focus?.remaining.length === 1)
  return {
    ...(suggestion && { suggestion }),
    ...(more.length && { more }),
    ...(extra && { extra: { noteId: extra.noteId, remaining: extra.focus.remaining } }),
  }
}

// A receipt belongs to one revision and one direct review of its recipient.
// Fetch receipts in bulk, including the anchor revision and active parameter
// generation. A deleted anchor or newer grade must never leave a hidden note.
export function receipts(db, ids) {
  const current = new Map()
  if (!ids.length) return current
  const rows = db.prepare(`
    SELECT e.note_id AS id, e.result, n.rev, r.due, p.version, p.activated_at,
      (SELECT max(id) FROM review_log WHERE note_id = e.note_id) AS gradeId
    FROM events e JOIN notes n ON n.id = e.note_id JOIN review_state r ON r.note_id = n.id
    JOIN fsrs_active p ON p.id = 1
    WHERE e.action = 'answer' AND e.actor = 'user' AND e.result GLOB ?
      AND e.note_id IN (SELECT value FROM json_each(?)) AND r.learning_step = -1
      AND NOT EXISTS (SELECT 1 FROM events newer WHERE newer.note_id = e.note_id
        AND newer.id > e.id AND newer.action = 'answer')
  `).all(PREFIX + '*', JSON.stringify(ids))
  if (!rows.length) return current
  const anchors = new Set()
  for (const row of rows) {
    let data
    try { data = JSON.parse(row.result.slice(PREFIX.length)) } catch { continue }
    if (!data || row.rev !== data.rev || row.due !== data.due || row.version !== data.version
      || row.activated_at !== data.activated || row.gradeId !== data.gradeId
      || !Array.isArray(data.covered) || !data.covered.length || !Array.isArray(data.remaining)
      || !Array.isArray(data.anchors) || !data.anchors.length || !data.anchors.every(a => a?.id && a.rev)
      || (!data.remaining.length && !Number.isFinite(Date.parse(data.until)))) continue
    for (const a of data.anchors) anchors.add(a.id)
    current.set(row.id, data)
  }
  const revisions = new Map(db.prepare('SELECT id, rev FROM notes WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify([...anchors])).map(n => [n.id, n.rev]))
  for (const [id, data] of current) {
    if (data.anchors.some(a => revisions.get(a.id) !== a.rev)) current.delete(id)
  }
  return current
}

function clean(points) {
  if (!Array.isArray(points) || points.some(s => typeof s !== 'string' || !s.trim())) {
    throw new Error('每张关联笔记都要分别列出实际考到和仍待练的步骤。')
  }
  return [...new Set(points.map(s => s.trim()))]
}

function proposals(db, anchor, items, now) {
  if (!Array.isArray(items) || !items.length) throw new Error('请逐题列出关联笔记和覆盖点。')
  const ids = new Set([anchor.id])
  const existing = receipts(db, items.map(item => item?.noteId))
  const ready = []
  const skipped = []
  for (const item of items) {
    const { noteId } = item ?? {}
    if (!noteId || typeof noteId !== 'string' || ids.has(noteId)) throw new Error('主考点单独自评，每张关联笔记只列一次。')
    ids.add(noteId)
    const steps = clean(item.steps)
    const remaining = clean(item.remaining)
    if (!steps.length || steps.some(s => remaining.includes(s))) throw new Error('请只列本题实际考到的步骤，和待练项分开。')
    const row = db.prepare(`SELECT n.rev, n.title, r.due, r.stability, p.version, p.activated_at AS activated,
        (SELECT max(id) FROM review_log WHERE note_id = n.id) AS gradeId
      FROM notes n JOIN review_state r ON r.note_id = n.id JOIN fsrs_active p ON p.id = 1
      WHERE n.id = ? AND r.due <= ? AND r.reviews > 0 AND r.learning_step = -1`).get(noteId, now)
    const prior = existing.get(noteId)
    if (!row?.gradeId || !(row.stability > 0) || prior?.until) {
      skipped.push(noteId)
      continue
    }
    const pending = readPracticeGaps(db, noteId)
    const { title, stability, ...basis } = row
    // A step label is a stable reference from the previous tool result. No
    // parsing of subject matter or student answers. Omitted points survive.
    const outstanding = (prior?.remaining ?? []).filter(step => !steps.includes(step))
    const rest = [...new Set([...outstanding, ...remaining, ...pending.map(g => g.step)])]
    const previous = (prior?.covered ?? []).filter(step => !rest.includes(step))
    const fresh = steps.filter(step => !previous.includes(step))
    if (!fresh.length) {
      skipped.push(noteId)
      continue
    }
    const anchors = (prior?.anchors ?? []).filter(a => a.id !== anchor.id)
    anchors.push({ id: anchor.id, rev: anchor.rev })
    const until = rest.length ? null : deferUntil(db, noteId, now, stability)
    ready.push({ noteId, title, basis: { ...basis, anchors }, steps: fresh, previous, remaining: rest, until })
  }
  return { ready, skipped }
}

function choices(anchor, ready) {
  // The native composer folds long headings. Put the consequence next to
  // the first option for each note, not in the collapsible question text.
  const options = [{ label: SKIP }]
  const points = []
  const single = ready.length === 1
  for (const row of ready) {
    const effect = row.remaining.length
      ? '仍需练习 · ' + row.remaining.join('、')
      : '该笔记全部选中后暂缓至 ' + new Date(row.until).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
    const previous = row.previous.length ? '。已确认 · ' + row.previous.join('、') : ''
    for (const [index, step] of row.steps.entries()) {
      // Keep user-authored text inside quotes. A trailing "(recommended)"
      // would otherwise preselect the option in the DSH composer.
      const label = `${points.length + 1}. ${single ? '' : row.title + ' · '}「${step}」`
      points.push({ label, row, step })
      options.push(index === 0 ? { label, description: effect + previous } : { label })
    }
  }
  if (points.length > 1) options.splice(1, 0, { label: ALL })
  const question = {
    id: 'fire', multiSelect: true, options,
    question: `${single ? ready[0].title : anchor.title} · 哪些步骤是你独立做对的？`,
    detail: '对照答案后勾选。给过提示、直接给出或没做的留空。主考点另行自评。',
  }
  return { question, points }
}

// DSH supplies the actual click. Never accept a model-authored confirmation.
// No transaction remains open while the student compares the solution.
export async function confirmExercise(deps, anchor, items, exec) {
  const { db } = deps
  const clock = () => deps.now?.() ?? new Date().toISOString()
  const shownAt = clock()
  const plan = proposals(db, anchor, items, shownAt)
  const none = reason => ({ ok: false, confirmed: [], skipped: plan.skipped, reason })
  if (!plan.ready.length) return none('没有可计入的到期关联项。学习中、尚未到期或本轮已确认的项保留原安排。')
  const { question, points } = choices(anchor, plan.ready)
  const answer = await deps.askFire?.(question, exec)
  const selected = answer?.selected
  if (exec?.signal?.aborted || answer?.custom || !Array.isArray(selected) || !selected.length
    || selected.includes(SKIP) || selected.some(s => !question.options.some(o => o.label === s))
    || (selected.includes(ALL) && selected.length !== 1)) return none('没有收到有效的本人点选。')
  const now = clock()
  db.exec('BEGIN IMMEDIATE')
  try {
    const fresh = db.prepare('SELECT id, rev FROM notes WHERE id = ?').get(anchor.id)
    if (!fresh || plan.ready.some(row => row.until && row.until <= now)
      || JSON.stringify(proposals(db, fresh, items, shownAt)) !== JSON.stringify(plan)) {
      db.exec('ROLLBACK')
      return none('笔记、复查步骤或排期已变化，请重新查看。')
    }
    const confirmed = []
    for (const row of plan.ready) {
      const picked = points.filter(p => p.row === row && (selected.includes(ALL) || selected.includes(p.label))).map(p => p.step)
      if (!picked.length) continue
      const covered = [...row.previous, ...picked]
      const remaining = [...row.remaining, ...row.steps.filter(step => !covered.includes(step))]
      const until = remaining.length ? null : row.until
      const receipt = { ...row.basis, covered, remaining, until }
      db.prepare("DELETE FROM events WHERE note_id = ? AND action = 'answer' AND actor = 'user' AND result GLOB ?")
        .run(row.noteId, PREFIX + '*')
      recordEvent(db, row.noteId, 'answer', { actor: 'user', now, result: PREFIX + JSON.stringify(receipt) })
      confirmed.push({ noteId: row.noteId, covered, remaining, until })
    }
    db.exec('COMMIT')
    return { ok: true, confirmed, skipped: plan.skipped }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// The old isolated scheduler capped implicit credit at half a hypothetical
// Good interval. Also bound it by current slow stability (days) so an overdue
// bonus on an ungraded answer cannot hide a topic for a whole exam period.
function deferUntil(db, noteId, now, stability) {
  const { options } = previewGrades(db, noteId, now)
  const halfGood = options.find(o => o.grade === GRADES.GOOD).intervalDays / 2
  return addDays(now, Math.min(stability, halfGood))
}
