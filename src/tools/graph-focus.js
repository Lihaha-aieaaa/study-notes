import { matchMaterials } from '../ingest/material-search.js'
import { listMaterials } from '../ingest/registry.js'
import { defineTool } from './define.js'

export function createGraphFocusTool(requestFocus, db) {
  return defineTool({
    name: 'study_graph_focus',
    description: '按用户要求打开并筛选当前会话的知识图谱。说「只看凝聚态」传 roots；说「图谱里搜能带」传 query；说「图谱只看某本资料」传 material（标题、关键词或已登记编号）；说「回到全部图谱」传空 roots。结果确认后才回复图谱已切换。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        roots: { type: 'array', items: { type: 'string' }, description: '学科根标签，例如 ["凝聚态"]；空数组恢复全部。' },
        query: { type: 'string', description: '笔记内容检索词。' },
        material: { type: 'string', description: '要看的资料标题、关键词或已登记编号。roots、query、material 三选一。' },
      },
    },
    text: (result) => result.ok
      ? `已在当前会话更新图谱。直接命中 ${result.hits} 张，图上 ${result.drawn} 张。`
      : result.candidates?.length
        ? ['有多份资料匹配，请选一本。', ...result.candidates.map(({ title, path, materialId }) =>
          `- ${title ?? materialId} · ${path}（${materialId}）`)].join('\n')
        : {
          'invalid-scope': '请从检索词、学科根标签和资料中选一种。',
          'no-material': '资料库里没有匹配项。可以试试完整书名或已登记编号。',
          'no-session': '需要在有侧栏的会话中使用图谱工具。',
          superseded: '有一条更新的图谱请求。',
        }[result.code] ?? '侧栏尚未确认筛选结果，请打开当前会话的图谱后重试。',
    async execute(args, exec) {
      const keys = Object.keys(args ?? {})
      const [key] = keys
      const value = args?.[key]
      const valid = key === 'roots'
        ? Array.isArray(value) && value.every((root) => typeof root === 'string' && root.trim() !== '')
        : (key === 'query' || key === 'material') && typeof value === 'string' && value.trim() !== ''
      if (keys.length !== 1 || !valid) return { ok: false, code: 'invalid-scope' }
      const sessionId = exec?.agent?.session?.header?.id
      if (typeof sessionId !== 'string' || sessionId === '') return { ok: false, code: 'no-session' }
      if (!requestFocus) return { ok: false, code: 'unavailable' }
      if (key === 'material') {
        const name = value.trim().replace(/^《(.+)》$/u, '$1').trim().toLowerCase()
        const rows = listMaterials(db)
        const byId = rows.find((row) => row.id === name)
        const exact = rows.filter((row) => row.title?.trim().toLowerCase() === name)
        const matches = byId ? [byId] : exact.length > 0 ? exact : matchMaterials(rows, name)
        if (matches.length === 0) return { ok: false, code: 'no-material' }
        if (matches.length > 1) {
          // Use the same candidate cap as study_source_open.
          const candidates = matches.slice(0, 8).map(({ id, title, path }) => ({ materialId: id, title, path }))
          return { ok: false, code: 'ambiguous-material', candidates }
        }
        return requestFocus(sessionId, { materialId: matches[0].id }, exec?.signal)
      }
      const scope = key === 'query' ? { query: value.trim() } : { roots: [...new Set(value.map((root) => root.trim()))] }
      return requestFocus(sessionId, scope, exec?.signal)
    },
  })
}
