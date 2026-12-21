/**
 * `study_graph_edge` — 让模型给图谱加/删/改带类型的边，并且整批可撤。
 *
 * ## What it refuses, and why
 *
 * - **没有依据的边**：`evidence` 为空直接拒绝。一条没有出处的关系是噪声，而且
 *   以后没人能判断它该不该留（用户 2026-11-08 的要求）。
 * - **环**：加边前查 `to → … → from`，能走通就拒绝，并把环上节点列出来——知识层级
 *   出现环一定是关系判断错了。
 * - **非法类型**：新建限 前置/推导/关联 三种（`src/graph-edges.js` 的
 *   `RELATION_TYPES`，也是数据库 CHECK 的唯一来源）。
 *
 * ## Batches
 *
 * 每次调用生成一个批次号（`b-<时间>-<随机>`），这一调用里改的边都记在
 * `edge_ops` 上；`action: 'undo'` + `batchId` 把它们整批撤掉（倒序回放）。
 * 模型一次改 5 条、用户说"撤了"，就是这个入口。
 *
 * ## 写后读回
 *
 * 数据层每次写完都会重读并比对（对不上直接抛错）；工具再用 `verified` 字段把
 * "这批改动真的落地了" 明确报出来，失败时不假装成功。
 *
 * @module study-notes/tools/graph-edge
 */
import {
  GraphEdgeError,
  MANUAL_BASIS,
  RELATION_TYPES,
  addEdge,
  getEdge,
  listEdges,
  removeEdge,
  requireEvidence,
  retypeEdge,
  undoBatch,
  verifyUndo,
} from '../graph-edges.js'
import { defineTool } from './define.js'

/** @returns {string} A fresh batch id for one tool call. */
export function newBatchId(nowIso) {
  const stamp = String(nowIso).replace(/[^0-9]/g, '').slice(0, 14)
  const random = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')
  return `b-${stamp}-${random}`
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: () => string, confirmPrerequisite?: (proposal: object, exec: object) => Promise<boolean> }} deps
 * @returns {object}
 */
export function createGraphEdgeTool(deps) {
  return defineTool({
    name: 'study_graph_edge',
    description:
      '改图谱的边（note 之间的关系）。关系只有三类：prerequisite 前置 / derivation 推导 / related 关联（从属与对比不画边：tag 父子、同父兄弟已经说清楚了）。action=add 加一条：from/to/relation/evidence 必填。**依据直接写在 evidence 里，用 [[…]] 写链接就行**：[[正则系综与微正则的区别]]（写它指的是什么，主用法）、[[P.42]] / [[P.42#2]]（页码 / 页码+段）、[[note:标题]]、[[tag:统计力学/系综]]；其中至少要有一个能落地（已有的 note 或存在的页），否则会被判 missing-anchor。解析不到的链接不算错，会标成「尚未创建」（界面画虚链接）——想到但还没写是正常状态。anchorMaterialId / anchorPage 等参数仍可传，但不是必须。如果这条边是用户自己说的，origin 设成 user 只写一句话即可，不用链接。成环一律拒绝并列出环上节点。remove 删一条；retype 改类型（同样要 evidence 且至少一个能落地的链接）；list 列边；undo 用 batchId 整批撤销。前置方向为基础 → 依赖它的知识。先说明缺了哪一步就做不了，再提交给用户确认。未确认可继续讲解，不要换类型绕过。每次调用返回一个 batchId。',
    parameters: {
      type: 'object',
      properties: {
        origin: {
          type: 'string',
          enum: ['model', 'user'],
          description: '这条边是谁提的：model（你自己）默认必填锚点；user（用户口述）只写一句话就行。默认 model。',
        },
        anchorMaterialId: { type: 'string', description: '锚点资料 id（模型加边必填）：这条关系的原文出自哪份资料。' },
        anchorPage: { type: 'integer', description: '锚点页码（模型加边必填，从 1 开始）。' },
        anchorParaStart: { type: 'integer', description: '锚点起始段号（可选，能带就带）。' },
        anchorParaEnd: { type: 'integer', description: '锚点结束段号（可选，默认等于起始段）。' },
        action: {
          type: 'string',
          enum: ['add', 'remove', 'retype', 'list', 'undo'],
          description: 'add / remove / retype / list / undo。',
        },
        from: { type: 'string', description: '起点 note 编号（add / remove / retype 必填）。' },
        to: { type: 'string', description: '终点 note 编号（add / remove / retype 必填）。' },
        relation: {
          type: 'string',
          enum: Object.keys(RELATION_TYPES),
          description: '新增和改类型用 prerequisite 前置 / derivation 推导 / related 关联。旧类型仅供查询。',
        },
        evidence: {
          type: 'string',
          description: '这条关系的依据（add / retype 必填）：哪一页、哪条定理、还是用户原话。为空即拒绝。',
        },
        noteId: { type: 'string', description: 'list 时只列和这张 note 有关的边。' },
        limit: { type: 'integer', description: 'list 最多几条（默认 200）。' },
        batchId: { type: 'string', description: 'undo 时必填：要撤哪一批（来自上一次调用的返回值）。' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          batchId: { type: 'string' },
          verified: { type: 'boolean' },
          changed: { type: 'number' },
          edge: { type: 'object', additionalProperties: true },
          edges: { type: 'array', items: { type: 'object', additionalProperties: true } },
          message: { type: 'string' },
        },
      },
    },
    text: renderEdge,
    async execute(args, exec) {
      const now = deps.now?.() ?? new Date().toISOString()
      const action = String(args?.action ?? '').trim()
      const batchId = newBatchId(now)
      if (!['add', 'remove', 'retype', 'list', 'undo'].includes(action)) {
        throw new Error(`action 只能是 add / remove / retype / list / undo，收到 ${JSON.stringify(args?.action)}`)
      }

      if (action === 'list') {
        const edges = listEdges(deps.db, {
          relation: args.relation,
          noteId: args.noteId,
          limit: args.limit,
        })
        return {
          ok: true,
          action,
          batchId,
          verified: true,
          changed: 0,
          edges,
          message: `共 ${edges.length} 条边${args.relation ? `（类型 ${RELATION_TYPES[args.relation] ?? args.relation}）` : ''}。`,
        }
      }

      if (action === 'undo') {
        const target = String(args?.batchId ?? '').trim()
        if (target === '') throw new Error('undo 需要 batchId：撤哪一批')
        const result = undoBatch(deps.db, { batchId: target, now })
        // Read back per op: every change this batch made must be gone/restored.
        const check = verifyUndo(deps.db, target)
        if (!check.ok) {
          throw new GraphEdgeError(`撤销 ${target} 没生效：${check.problems.join('；')}`, 'undo-incomplete', { batchId: target, problems: check.problems })
        }
        const verified = check.ok
        return {
          ok: true,
          action,
          batchId: target,
          verified,
          changed: result.reverted,
          edges: listEdges(deps.db, { limit: 50 }),
          message: `已撤销批次 ${target} 的 ${result.reverted} 次改动。`,
        }
      }

      const input = {
        from: args?.from,
        to: args?.to,
        relation: args?.relation,
        evidence: args?.evidence,
        origin: String(args?.origin ?? 'model').trim() || 'model',
        anchor: {
          materialId: args?.anchorMaterialId,
          page: args?.anchorPage,
          paraStart: args?.anchorParaStart,
          paraEnd: args?.anchorParaEnd,
        },
        batchId,
        now,
      }
      if (action !== 'remove' && String(input.relation ?? '').trim() === 'prerequisite') {
        const evidence = requireEvidence(input.evidence)
        const lookup = deps.db.prepare('SELECT title, rev FROM notes WHERE id = ?')
        const endpoints = () => [input.from, input.to].map(id => lookup.get(String(id ?? '').trim()))
        const before = endpoints()
        if (!before.every(Boolean)) throw new GraphEdgeError('前置关系两端都需要已有笔记', 'missing-note')
        const accepted = await deps.confirmPrerequisite?.({ from: before[0].title, to: before[1].title, evidence }, exec)
        if (accepted !== true || exec?.signal?.aborted || JSON.stringify(before) !== JSON.stringify(endpoints())) {
          return { ok: false, action, batchId, verified: false, changed: 0, message: '前置未确认或笔记已变更，未写入。可以继续讲解。' }
        }
      }
      if (action === 'add') {
        const added = addEdge(deps.db, input)
        const stored = getEdge(deps.db, String(args.from).trim(), String(args.to).trim())
        const verified = stored !== undefined
          && stored.relation === added.edge.relation
          && stored.evidence === added.edge.evidence
          && stored.batchId === batchId
        if (!verified) {
          throw new GraphEdgeError('写后读回不一致：加边的结果与库里的行对不上', 'readback-mismatch', { from: args.from, to: args.to })
        }
        return {
          ok: true,
          action,
          batchId,
          verified,
          changed: 1,
          edge: stored,
          message: `已加：${stored.from} → ${stored.to}（${stored.relationLabel}，依据「${stored.evidence}」）。要撤就 undo batchId=${batchId}。`,
        }
      }
      if (action === 'remove') {
        const removed = removeEdge(deps.db, { ...input, evidence: undefined })
        const stored = getEdge(deps.db, String(args.from).trim(), String(args.to).trim())
        const verified = stored === undefined
        if (!verified) {
          throw new GraphEdgeError('写后读回不一致：声明删除的边还在', 'readback-mismatch', { from: args.from, to: args.to })
        }
        return {
          ok: true,
          action,
          batchId,
          verified,
          changed: 1,
          edge: removed.removed,
          message: `已删：${removed.removed.from} → ${removed.removed.to}（原来 ${removed.removed.relationLabel}）。要撤销就 undo batchId=${batchId}。`,
        }
      }
      // retype
      const retyped = retypeEdge(deps.db, input)
      const stored = getEdge(deps.db, String(args.from).trim(), String(args.to).trim())
      const verified = stored !== undefined
        && stored.relation === retyped.edge.relation
        && stored.evidence === retyped.edge.evidence
      if (!verified) {
        throw new GraphEdgeError('写后读回不一致：改类型的结果与库里的行对不上', 'readback-mismatch', { from: args.from, to: args.to })
      }
      return {
        ok: true,
        action,
        batchId,
        verified,
        changed: 1,
        edge: stored,
        message: `已改：${stored.from} → ${stored.to} 从「${retyped.previous.relationLabel}」改成「${stored.relationLabel}」。要撤销就 undo batchId=${batchId}。`,
      }
    },
  })
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderEdge(value) {
  if (value?.ok !== true) return value?.message ?? '没有改动图谱的边。'
  const lines = [value.message ?? '']
  if (value.action === 'list') {
    for (const edge of (value.edges ?? []).slice(0, 20)) {
      lines.push(`- ${edge.from} → ${edge.to} · ${edge.relationLabel} · ${edge.origin}${edge.evidence ? ` · 依据：${edge.evidence}` : ''}`)
    }
    if ((value.edges ?? []).length > 20) lines.push(`…还有 ${value.edges.length - 20} 条`)
  } else if (value.edge !== undefined && value.edge !== null) {
    lines.push(`  ${value.edge.from} → ${value.edge.to} · ${value.edge.relationLabel} · batch ${value.batchId}`)
  }
  return lines.join('\n')
}

/** Re-exported so callers and tests do not need two imports. */
export { MANUAL_BASIS, RELATION_TYPES }
