/**
 * `study_note_delete` — 删一张（或一批）note，**删之前先把标题念出来**。
 *
 * 用户的 2026-11-08 需求：「之前的只是测试所以题目与 note 我后续会删除」。
 * 之前只有 HTTP 路由能删，模型没有工具，也就没法在对话里清测试数据。
 *
 * ## 为什么默认不删
 *
 * 删 note 是**不可逆**的（笔记正文、它的排期、它的事件、它的图谱边会一起没），
 * 而模型的第一次调用经常只是个模糊的「删掉那个吧」。所以这个工具分两步：
 *
 * 1. `confirmed` 不说或为 `false` → **回读每一张的标题与合计影响，不删**；
 * 2. 用户确认后带 `confirmed: true` 再调一次 —— 这时才真删。
 *
 * 这不是「多一步麻烦」，是让用户有机会看见「要删的是哪一张」。标题里出现别的
 * 内容就是他纠正的时机。
 *
 * 确认后，SQLite 同步删除该笔记的排期、事件、图谱边和全部评分流水。
 *
 * @module study-notes/tools/note-delete
 */
import { deleteNote, readNote } from '../notes.js'
import { defineTool } from './define.js'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync }} deps
 * @returns {object}
 */
export function createNoteDeleteTool(deps) {
  return defineTool({
    name: 'study_note_delete',
    description:
      '删 note（笔记正文 + 它的排期 + 它的事件 + 它的图谱边 + 它的全部复习流水）。'
      + '**流程写死，不许跳步**：① 先不带 `confirmed`（或 `confirmed: false`）调一次，工具只回读标题与影响、不删；'
      + '② 把「要删的是《标题》，确认吗？」原样说给用户；③ 用户明确说要删，才带 `confirmed: true` 再调一次。'
      + '**不设张数上限**（用户 2026-11-08 定）：安全阀不是数字，而是「先把**每一张**的标题都列出来，你点头之后再删」——'
      + '所以确认阶段会把全部标题逐条列出，不做「只列前 N 张」。'
      + '不存在的 id 不算错：回「没有这张」并给出 0 条，不假装删了。',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: '要删的一张 note 编号（来自 study_note_find / study_note_open）。' },
        noteIds: {
          type: 'array',
          items: { type: 'string' },
          description: '一次删多张（清测试数据用），不设上限；确认阶段会把每一张的标题都列出来供核对。',
        },
        confirmed: {
          type: 'boolean',
          description: '默认 false = 只回读标题与影响、不删。用户明确确认之后才传 true。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          deleted: { type: 'boolean' },
          confirmed: { type: 'boolean' },
          requested: { type: 'number' },
          removedCount: { type: 'number' },
          targets: { type: 'array', items: { type: 'object', additionalProperties: true } },
          missing: { type: 'array', items: { type: 'string' } },
          impact: { type: 'object', additionalProperties: true },
          message: { type: 'string' },
        },
      },
    },
    text: (value) => (typeof value?.message === 'string' ? value.message : '没能处理这次删除。'),
    execute(args) {
      const confirmed = args.confirmed === true
      const requested = normalizeIds(args)

      if (requested.length === 0) {
        return {
          ok: false,
          deleted: false,
          confirmed,
          requested: 0,
          removedCount: 0,
          targets: [],
          missing: [],
          impact: emptyImpact(),
          message: '没给要删的 id：传 noteId（一张）或 noteIds（多张）都行，这次什么都没删。',
        }
      }

      // 删之前先回读：标题是用户唯一能用来判断「是不是这张」的东西。
      const targets = []
      const missing = []
      for (const id of requested) {
        const note = readNote(deps.db, id)
        if (note === null || note === undefined) {
          missing.push(id)
          continue
        }
        const state = deps.db.prepare('SELECT due, preset FROM review_state WHERE note_id = ?').get(id)
        const events = Number(deps.db.prepare('SELECT COUNT(*) AS n FROM events WHERE note_id = ?').get(id)?.n ?? 0)
        const log = Number(deps.db.prepare('SELECT COUNT(*) AS n FROM review_log WHERE note_id = ?').get(id)?.n ?? 0)
        const edges = Number(
          deps.db
            .prepare('SELECT COUNT(*) AS n FROM graph_edges WHERE from_note = ? OR to_note = ?')
            .get(id, id)?.n ?? 0,
        )
        targets.push({
          noteId: id,
          title: note.title,
          due: state?.due ?? null,
          hasState: state !== undefined,
          events,
          edges,
          reviewLogEntries: log,
        })
      }

      if (targets.length === 0) {
        return {
          ok: true,
          deleted: false,
          confirmed,
          requested: requested.length,
          removedCount: 0,
          targets: [],
          missing,
          impact: emptyImpact(),
          message: missing.length === 1
            ? `没有这张 note（${missing[0]}），没有删任何东西。`
            : `没有这些 note（${missing.join('、')}），没有删任何东西。`,
        }
      }

      const impact = {
        // 「排期」= 会被级联删掉的 review_state 行数（有 due 没 due 都算一行记录）。
        scheduled: targets.filter((entry) => entry.hasState).length,
        events: targets.reduce((sum, entry) => sum + entry.events, 0),
        edges: targets.reduce((sum, entry) => sum + entry.edges, 0),
        reviewLogEntries: targets.reduce((sum, entry) => sum + entry.reviewLogEntries, 0),
      }

      if (!confirmed) {
        // 只问不删。**每一张的标题都列出来**——这是唯一的防误删手段：
        // 少列一张，用户就没法核对那一张是不是自己点的。所以这里不做展示上限。
        const lines = targets.map((entry, index) => `${index + 1}. 《${entry.title}》`)
        const missingLine = missing.length > 0 ? `\n没找到（不存在，不会删）：${missing.join('、')}` : ''
        return {
          ok: true,
          deleted: false,
          confirmed: false,
          requested: requested.length,
          removedCount: 0,
          targets,
          missing,
          impact,
          message: `要删的是这 ${targets.length} 张，确认吗？\n${lines.join('\n')}${missingLine}\n`
            + `合计：共 ${targets.length} 张；将删：排期 ${impact.scheduled} 条、事件 ${impact.events} 条、`
            + `图谱边 ${impact.edges} 条、复习流水 ${impact.reviewLogEntries} 条。\n`
            + '确认后带 confirmed=true 再调一次（这一条不影响任何数据）。',
        }
      }

      let removed = 0
      for (const entry of targets) {
        if (deleteNote(deps.db, entry.noteId)) removed += 1
      }
      const listed = targets.map((entry) => `《${entry.title}》`).join('、')
      const missingNote = missing.length > 0 ? `没找到（未删）：${missing.join('、')}。` : ''
      // 「这次给了 N 个 id」与「实际删掉 M 张」可能不等：有的根本不存在，有的在
      // 读与删之间被别处删掉了（界面/另一个进程也在动这份库）。差多少报多少。
      const shortfall = requested.length - removed
      const shortfallNote = shortfall > 0
        ? `注意：这次给了 ${requested.length} 个 id，实际删掉 ${removed} 张，差 ${shortfall} 张`
          + '（不存在的见下；也可能是删的一瞬间被别处删了）。'
        : ''
      return {
        ok: true,
        deleted: removed > 0,
        confirmed: true,
        requested: requested.length,
        removedCount: removed,
        confirmedCount: targets.length,
        shortfall,
        targets,
        missing,
        impact,
        message: `已删 ${removed} 张：${listed}。`
          + `一起删掉：排期 ${impact.scheduled} 条、事件 ${impact.events} 条、图谱边 ${impact.edges} 条、`
          + `复习流水 ${impact.reviewLogEntries} 条。${shortfallNote}${missingNote}`,
      }
    },
  })
}

/**
 * 把 `noteId` / `noteIds` 合并成一份去重后的 id 列表（保持传入顺序）。
 *
 * @param {{ noteId?: unknown, noteIds?: unknown }} args
 * @returns {string[]}
 */
function normalizeIds(args) {
  const raw = []
  if (typeof args.noteId === 'string' && args.noteId.trim() !== '') raw.push(args.noteId.trim())
  if (Array.isArray(args.noteIds)) {
    for (const entry of args.noteIds) {
      if (typeof entry === 'string' && entry.trim() !== '') raw.push(entry.trim())
    }
  }
  return [...new Set(raw)]
}

/** 「什么都没删」时的影响计数，形状与真实影响一致（下游不用判空）。 */
function emptyImpact() {
  return { scheduled: 0, events: 0, edges: 0, reviewLogEntries: 0 }
}
