/**
 * `study_source_open` — 「打开第 2 周的资料」.
 *
 * Opens a *material* in the reader, at a page. Resolution order:
 *
 * 1. `materialId` — exact, no guessing.
 * 2. `path` — register it (path + hash only, never a copy) and open it.
 * 3. `query` — match against title / path / subject / grade / volume.
 *    Zero matches → say so. **More than one → list the candidates and ask**;
 *    design doc §4.6: "定位不到就反问，不许猜".
 *
 * The URL it returns is the reader page with `?material=<id>&page=<n>`; the
 * page reads those two parameters itself (t4 owns the page, this tool owns the
 * address contract).
 *
 * @module study-notes/tools/source-open
 */
import { matchMaterials } from '../ingest/material-search.js'
import { getMaterial, listMaterials, registerMaterial } from '../ingest/registry.js'
import { READER_PATH, openRequests } from '../reader.js'
import { defineTool } from './define.js'

export { queryGroups, VOLUME_ALIASES } from '../ingest/material-search.js'

/**
 * @param {{
 *   db: import('node:sqlite').DatabaseSync,
 *   paths: ReturnType<typeof import('../paths.js').layout>,
 * }} deps
 * @returns {object}
 */
export function createSourceOpenTool(deps) {
  return defineTool({
    name: 'study_source_open',
    description:
      '在侧边窗打开一本资料（.pdf 书 / .pptx 课件 / .epub / .md 笔记），可翻到指定页。给 materialId、文件路径或关键词三选一；关键词匹配到多本时不会替你挑，会列出候选让你确认。只打开资料，不读正文、不建 note。',
    parameters: {
      type: 'object',
      properties: {
        materialId: { type: 'string', description: '已登记资料的编号（16 位十六进制，来自 materials 列表或资料摄取结果）。' },
        sessionId: { type: 'string', description: '当前会话 id：给了就把侧边栏阅读器切到这本书这一页；省略只返回地址、不移动界面。' },
        path: {
          type: 'string',
          description: '资料的绝对路径，支持 .pdf / .pptx / .epub / .md / .markdown；没登记过会先登记（只存路径与哈希，不复制文件）。',
        },
        query: { type: 'string', description: '按书名 / 路径 / 学科 / 年级 / 册次模糊找，例如「八年级下册 数学」。' },
        page: { type: 'integer', description: '要翻到第几页（1 起）。省略时恢复本会话这本资料的上次页码；没有记录则从第一页开始。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'string' },
          materialId: { type: 'string' },
          // Nullable: a material row may have no title, and an unparsed book
          // has no page count yet. `oneOf` is the subset's way to say that.
          title: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          page: { oneOf: [{ type: 'number' }, { type: 'null' }] },
          pageCount: { oneOf: [{ type: 'number' }, { type: 'null' }] },
          url: { type: 'string' },
          dataUrl: { type: 'string' },
          candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
          message: { type: 'string' },
        },
      },
    },
    text: renderOpened,
    execute(args) {
      const sessionId = typeof args?.sessionId === 'string' ? args.sessionId : ''
      const page = toPage(args.page)
      const materialId = typeof args.materialId === 'string' ? args.materialId.trim() : ''
      const filePath = typeof args.path === 'string' ? args.path.trim() : ''
      const query = typeof args.query === 'string' ? args.query.trim() : ''

      if (materialId !== '') {
        const row = getMaterial(deps.db, materialId)
        if (row === undefined) {
          return {
            ok: false,
            code: 'unknown-material',
            message: `没有登记过的资料编号：${materialId}`,
            candidates: suggest(deps.db, query),
          }
        }
        return opened(row, page, sessionId)
      }

      if (filePath !== '') {
        try {
          return opened(registerMaterial(deps.db, filePath), page, sessionId)
        } catch (error) {
          return { ok: false, code: 'not-a-file', message: String(error?.message ?? error), candidates: [] }
        }
      }

      if (query !== '') {
        const matches = matchMaterials(listMaterials(deps.db), query)
        if (matches.length === 0) {
          return { ok: false, code: 'no-match', message: `库里没有匹配「${query}」的资料`, candidates: [] }
        }
        if (matches.length > 1) {
          return {
            ok: false,
            code: 'ambiguous',
            message: `有 ${matches.length} 本资料匹配「${query}」，是哪一本？`,
            candidates: matches.slice(0, 8).map(candidate),
          }
        }
        return opened(matches[0], page, sessionId)
      }

      return {
        ok: false,
        code: 'no-target',
        message: '请给 materialId、path 或 query 中的至少一个',
        candidates: [],
      }
    },
  })

  /**
   * @param {any} row
   * @param {number|null} page
   * @returns {object}
   */
  function opened(row, page, sessionId) {
    const pageCount = Number.isFinite(row.page_count) && row.page_count > 0 ? row.page_count : null
    const requested = page === null ? null : pageCount === null ? page : Math.min(page, pageCount)
    const query = new URLSearchParams({ material: row.id })
    if (requested !== null) query.set('page', String(requested))
    const request = openRequests.record(sessionId, {
      url: `${READER_PATH}?${query.toString()}`, materialId: row.id,
      page: requested, title: row.title ?? null,
    })
    if (sessionId && request === null) return {
      ok: false, code: 'open-queue-full', openRequest: false,
      url: `${READER_PATH}?${query.toString()}`,
      message: '待打开资料请求已满，请切回该会话处理后重试。',
    }
    return {
      ok: true,
      materialId: row.id,
      title: row.title ?? null,
      format: row.format,
      status: row.status,
      page: requested,
      pageCount,
      parsed: row.status === 'parsed' || row.status === 'scanned',
      // Page text is fetched by the page from the same JSON endpoint the tool
      // layer uses; opening never blocks on a parse the user did not ask for.
      dataUrl: `/study-notes/material/${row.id}`,
      url: `${READER_PATH}?${query.toString()}`,
      message: `${row.title ?? row.path}${requested === null ? '' : ` · P.${requested}`}`,
      openRequest: request !== null,
    }
  }
}

/**
 * @param {any} row
 * @returns {object}
 */
function candidate(row) {
  return {
    materialId: row.id,
    title: row.title ?? null,
    path: row.path,
    format: row.format,
    grade: row.grade ?? null,
    volume: row.volume ?? null,
  }
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} query
 * @returns {object[]}
 */
function suggest(db, query) {
  if (query === '') return []
  return matchMaterials(listMaterials(db), query).slice(0, 8).map(candidate)
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function toPage(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : null
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderOpened(value) {
  if (value.ok !== true) {
    const lines = [value.message ?? '没能打开资料']
    if (Array.isArray(value.candidates) && value.candidates.length > 0) {
      lines.push('', '候选：')
      for (const item of value.candidates) {
        lines.push(`- ${item.title ?? item.path}（${item.materialId}）`)
      }
    }
    return lines.join('\n')
  }
  return [value.message ?? '', `地址：${value.url}`].filter(Boolean).join('\n')
}
