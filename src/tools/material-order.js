/**
 * `study_material_order` — 「这份资料是第三周」/「这两份换一下」.
 *
 * The user's ordering decision (2026-11-08) is "顺序靠标签，不靠解析文档结构",
 * so the model needs a tool that edits the explicit position and nothing else:
 *
 * - **set** one material's position (`order` accepts `第三周` / `week3` /
 *   `Lecture 5` / `2024-10-07` / a bare number);
 * - **swap** two materials' positions (`swapWith`);
 * - **list** the current order read-only.
 *
 * Every write is followed by a **read-back** of the whole ordered table: the
 * answer says `verified: true` only when the database actually shows the
 * requested position afterwards. A failed write, an ambiguous query, or an
 * unparsable position is reported with the reason — never as a silent success.
 *
 * One job, one tool: this does not reorder notes, does not touch tags, and does
 * not parse anything.
 *
 * @module study-notes/tools/material-order
 */
import { getMaterial, listMaterials } from '../ingest/registry.js'
import {
  UNPOSITIONED,
  listMaterialsInOrder,
  materialOrderView,
  parseOrderValue,
  setMaterialOrder,
  swapMaterialOrder,
} from '../order.js'
import { defineTool } from './define.js'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: () => string }} deps
 * @returns {object}
 */
export function createMaterialOrderTool(deps) {
  return defineTool({
    name: 'study_material_order',
    description:
      '改资料的阅读顺序（顺序靠标签，不解析文档结构）。给一份资料设顺序（「第三周」/week3/Lecture 5/2024-10-07/数字都认得），或者让两份资料互换顺序；不给要改的内容就只读当前顺序表。改完会读回确认。没设顺序的资料一律排末尾并标「未定位」。'
      + '用户说「A 资料先、B 资料后」时先用 list 读现有位置，再按用户指明的先后安排，仅调整涉及的资料。'
      + '用户要你判断时，先看资料标题、目录或导读中明确的周次、讲次和前置说明。拿不准就给候选顺序和依据，请用户选定后再写入。'
      + '直接照用户明确给出的顺序办，工具写入后用读回值核对先后。',
    parameters: {
      type: 'object',
      properties: {
        materialId: { type: 'string', description: '要改顺序的资料编号（与 query 二选一）。' },
        query: {
          type: 'string',
          description: '按书名/路径/学科关键词定位资料；只有唯一匹配才会动，多本会列候选让你确认。',
        },
        order: {
          type: 'string',
          description: '新的顺序位：可以写「第三周」「第3讲」「week3」「Lecture 5」「2024-10-07」，或直接给数字。',
        },
        swapWith: {
          type: 'string',
          description: '要与它互换顺序的另一份资料（资料编号或关键词）。给了这个就不要再给 order。',
        },
        list: { type: 'boolean', description: 'true = 只读当前顺序表，不改任何东西。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          code: { type: 'string' },
          action: { type: 'string' },
          verified: { type: 'boolean' },
          message: { type: 'string' },
          changed: { type: 'array', items: { type: 'object', additionalProperties: true } },
          order: { type: 'array', items: { type: 'object', additionalProperties: true } },
          candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
    },
    text: renderOrder,
    execute(args) {
      const wantsList = args.list === true || (args.order === undefined && args.swapWith === undefined)
      if (wantsList) {
        return {
          ok: true,
          action: 'list',
          verified: true,
          message: '当前资料顺序（未设顺序的排末尾，标「未定位」）。',
          changed: [],
          order: orderTable(deps.db),
        }
      }

      if (args.order !== undefined && args.swapWith !== undefined) {
        throw new Error('一次只做一件事：设顺序（order）和互换（swapWith）分开调用')
      }

      const target = resolveOne(deps.db, args)
      if (target.ok !== true) return target

      if (args.swapWith !== undefined) {
        const other = resolveOne(deps.db, { materialId: isIdLike(args.swapWith) ? args.swapWith : undefined, query: isIdLike(args.swapWith) ? undefined : args.swapWith })
        if (other.ok !== true) return { ...other, message: `要互换的另一份资料没定位到：${other.message}` }
        if (other.material.id === target.material.id) throw new Error('两个参数指向同一份资料，没法和自己互换')

        const before = { left: materialOrderView(target.material), right: materialOrderView(other.material) }
        swapMaterialOrder(deps.db, target.material.id, other.material.id, { now: deps.now?.() })
        const after = orderRow(deps.db, target.material.id)
        const afterOther = orderRow(deps.db, other.material.id)
        const verified = after.order.label === before.right.label && afterOther.order.label === before.left.label
        return {
          ok: true,
          action: 'swap',
          verified,
          message: verified
            ? `已互换：「${titleOf(target.material)}」与「${titleOf(other.material)}」的顺序换了。`
            : '交换写入后读回与预期不一致，请再读一次顺序表确认。',
          changed: [
            { materialId: target.material.id, title: titleOf(target.material), before: before.left, after: after.order },
            { materialId: other.material.id, title: titleOf(other.material), before: before.right, after: afterOther.order },
          ],
          order: orderTable(deps.db),
        }
      }

      const parsed = parseOrderValue(args.order)
      if (parsed === null) {
        throw new Error(`没看懂这个顺序位：${JSON.stringify(args.order)}。可以写「第三周」「第3讲」「week3」「Lecture 5」「2024-10-07」，或直接给数字。`)
      }
      const before = materialOrderView(target.material)
      setMaterialOrder(deps.db, target.material.id, parsed, { now: deps.now?.() })
      const after = orderRow(deps.db, target.material.id)
      const verified = after.order.key === parsed.key && after.order.source === 'user'
      return {
        ok: true,
        action: 'set',
        verified,
        message: verified
          ? `已把「${titleOf(target.material)}」设为 ${after.order.label}（${after.order.key}，来自你的指定）。`
          : '写入后读回与预期不一致，请再读一次顺序表确认。',
        changed: [{ materialId: target.material.id, title: titleOf(target.material), before, after: after.order }],
        order: orderTable(deps.db),
      }
    },
  })

  /**
   * Resolve exactly one material, or answer with the candidates.
   *
   * "定位不到就反问，不许猜" applies here too: an ambiguous query changes
   * nothing and lists what it found.
   *
   * @param {import('node:sqlite').DatabaseSync} db
   * @param {{ materialId?: unknown, query?: unknown }} input
   * @returns {{ ok: true, material: any } | { ok: false, code: string, message: string, candidates?: any[] }}
   */
  function resolveOne(db, input) {
    const id = typeof input.materialId === 'string' ? input.materialId.trim() : ''
    if (id !== '') {
      const row = getMaterial(db, id)
      if (row === undefined) {
        return { ok: false, code: 'unknown-material', message: `没有登记过的资料编号：${id}`, candidates: [] }
      }
      return { ok: true, material: row }
    }
    const query = typeof input.query === 'string' ? input.query.trim() : ''
    if (query === '') {
      return { ok: false, code: 'no-target', message: '要给 materialId 或 query，或者 list=true 只读顺序。', candidates: [] }
    }
    const matches = searchMaterials(db, query)
    if (matches.length === 0) {
      return { ok: false, code: 'no-match', message: `库里没有匹配「${query}」的资料`, candidates: [] }
    }
    if (matches.length > 1) {
      return {
        ok: false,
        code: 'ambiguous',
        message: `有 ${matches.length} 本资料匹配「${query}」，是哪一本？`,
        candidates: matches.slice(0, 8).map((row) => ({
          materialId: row.id,
          title: titleOf(row),
          path: row.path,
          order: materialOrderView(row),
        })),
      }
    }
    return { ok: true, material: matches[0] }
  }
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isIdLike(value) {
  return typeof value === 'string' && /^[0-9a-f]{8,32}$/i.test(value.trim())
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} query
 * @returns {any[]}
 */
function searchMaterials(db, query) {
  const needle = query.toLowerCase()
  return listMaterials(db).filter((row) => {
    const haystack = [row.title, row.path, row.subject, row.grade, row.volume, row.semester, row.publisher]
      .filter((value) => typeof value === 'string')
      .join(' ')
      .toLowerCase()
    return haystack.includes(needle)
  })
}

/**
 * The whole ordered table, as the tool reports it.
 *
 * Built from `listMaterialsInOrder`, i.e. through the same read path the rest of
 * the plugin uses: listing is "reading a material", so an unpositioned material
 * gets its file-name position here and is persisted, not merely displayed.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {object[]}
 */
function orderTable(db) {
  return listMaterialsInOrder(db).map((row) => ({
    position: row.position,
    materialId: row.id,
    title: titleOf(row),
    path: row.path,
    order: row.order,
  }))
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @returns {{ materialId: string, title: string, order: any }}
 */
function orderRow(db, id) {
  const row = db.prepare('SELECT * FROM materials WHERE id = ?').get(id)
  return { materialId: row.id, title: titleOf(row), order: materialOrderView(row) }
}

/**
 * @param {any} row
 * @returns {string}
 */
function titleOf(row) {
  if (typeof row?.title === 'string' && row.title !== '') return row.title
  const path = String(row?.path ?? '')
  const parts = path.split(/[\\/]+/).filter((part) => part !== '')
  return parts[parts.length - 1] ?? String(row?.id ?? '资料')
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderOrder(value) {
  if (value.ok !== true) {
    const lines = [value.message ?? '没能改顺序']
    for (const candidate of value.candidates ?? []) {
      lines.push(`- ${candidate.title}（${candidate.materialId}）`)
    }
    return lines.join('\n')
  }
  const lines = [value.message ?? '']
  // Two files can share a title (「讲义」), which makes a two-line list useless
  // for "swap these two". When that happens, append a short id so the next call
  // can name the material unambiguously.
  const counts = new Map()
  for (const item of value.order ?? []) counts.set(item.title, (counts.get(item.title) ?? 0) + 1)
  for (const item of value.order ?? []) {
    const mark = item.order.missing ? UNPOSITIONED : item.order.label
    const suffix = (counts.get(item.title) ?? 0) > 1 ? `（${String(item.materialId).slice(0, 8)}）` : ''
    lines.push(`${item.position}. ${item.title}${suffix} · ${mark}`)
  }
  return lines.join('\n')
}
