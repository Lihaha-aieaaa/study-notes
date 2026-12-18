/** Read, preview, or apply review parameters through the existing ledger transaction. */
import { DEFAULT_PARAMS, sanitizeParams, statesEqual } from '../fsrs.js'
import { activateParams, applyParams, activeParams, currentVersion, ensureDefaultParams, getParams, listParams, readStates, replayWithParams } from '../review-log.js'
import { defineTool } from './define.js'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: () => string }} deps
 * @returns {object}
 */
export function createParamsTool(deps) {
  return defineTool({
    name: 'study_params',
    description:
      '用户只说想修改复习机制时，先 get，再用白话解释参数作用及四档后果，等用户选定；已有明确数值就直接应用。学习步骤采用 Anki 推进规则，默认1分钟→10分钟：第一次会了10分钟，第二次会了毕业；第一步勉强5分30秒，第二步勉强10分钟；忘了回首步，太简单毕业。毕业按FSRS的3分计算。修改步骤前解释首步、下一步和毕业条件。查看、试算或立即应用复习参数。用户明确说“把保持率改成95%”“换回之前那套参数”时，用 action=apply 直接生效，不需要先 propose 或再次确认。'
      + 'get 查看当前和历史配置；propose 只试算不写入；apply 修改提供的字段并保留其余参数，或用 version 切换已有配置。'
      + '应用会用完整评分历史重算所有笔记的记忆状态和到期时间，保留原始评分记录，不清空学习进度。无需用户起版本名。'
      + '目前支持34权重的FSRS-7和17权重的FSRS-4.5，不支持任意算法。FSRS-7按原生小数天安排日内复习；不设每天次数或主动通知频率。',

    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['get', 'propose', 'apply'],
          default: 'get',
          description: 'get=查看；propose=试算；apply=立即应用并重算排期。',
        },
        version: { type: 'string', description: 'get 查看该配置；propose 试算该配置；apply 切换该配置。与 params/weights 互斥。' },
        params: {
          type: 'object',
          additionalProperties: false,
          properties: {
            requestRetention: { type: 'number', description: '目标记忆保持率（大于0且小于1；95%传0.95）。' },
            maximumInterval: { type: 'number', description: '最大间隔天数（默认 36500）。' },
            learningSteps: {
              type: 'array',
              items: { oneOf: [{ type: 'string' }, { type: 'number' }] },
              description: 'Anki学习步骤，默认 ["1m","10m"]。忘了回首步；勉强重复当前步（首步取前两步平均）；会了前进一步，走完毕业；太简单立即毕业。支持分钟m/小时h/天d或数字天数，各步>0且≤4天。空数组=纯FSRS。',
            },
          },
          description: 'propose/apply 修改的参数；未提供的字段保留当前值。',
        },
        weights: {
          type: 'array',
          items: { type: 'number' },
          description: 'propose/apply 用的 FSRS 权重。FSRS-7 为 34 个，旧 FSRS-4.5 为 17 个；省略则沿用当前权重。',
        },
        sampleSize: {
          type: 'integer',
          default: 3,
          description: 'propose 时最多举几条例子（默认 3）。',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          wrote: { type: 'boolean' },
          activeVersion: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          versions: { type: 'array', items: { type: 'object', additionalProperties: true } },
          params: { type: 'object', additionalProperties: true },
          proposal: { type: 'object', additionalProperties: true },
          message: { type: 'string' },
        },
      },
    },
    text: renderParams,
    execute(args) {
      const action = args?.action ?? 'get'
      if (action === 'get') return getAction(deps, args ?? {})
      if (action === 'propose') return proposeAction(deps, args)
      if (action === 'apply') return applyAction(deps, args)
      throw new Error(`不支持的参数操作：${action}`)
    },
  })
}

/**
 * @param {{ db: any }} deps
 * @param {any} args
 * @returns {object}
 */
function getAction(deps, args) {
  // A fresh database has no active version until something needs one; reading
  // the parameter card is such a moment, so the built-in default is registered
  // here (idempotent). This is initialisation, not a configuration change: the
  // second `get` returns exactly the same version and row count.
  ensureDefaultParams(deps.db, { now: deps.now?.() ?? new Date().toISOString() })
  const version = typeof args.version === 'string' && args.version.trim() !== '' ? args.version.trim() : null
  const active = activeParams(deps.db)
  if (version !== null) {
    const params = getParams(deps.db, version)
    if (params === undefined) throw new Error(`没有这个参数版本：${version}`)
    return {
      ok: true,
      action: 'get',
      wrote: false,
      activeVersion: currentVersion(deps.db),
      versions: listParams(deps.db).map(summarizeVersion),
      params,
      message: `版本 ${params.version} 的参数（当前生效：${currentVersion(deps.db) ?? '无'}）。`,
    }
  }
  return {
    ok: true,
    action: 'get',
    wrote: false,
    activeVersion: active?.version ?? null,
    versions: listParams(deps.db).map(summarizeVersion),
    params: active ?? null,
    message: active === null
      ? '还没有生效的参数版本（第一次复习时会自动登记内置默认）。'
      : `当前生效 ${active.version}：保持率 ${active.params.requestRetention}、最大间隔 ${active.params.maximumInterval} 天，学习步骤 ${formatSteps(active.params.learningSteps)}。`,
  }
}

/**
 * Dry-run a parameter change: replay under the candidate and report the diff.
 * **No writes of any kind.**
 *
 * @param {{ db: any }} deps
 * @param {any} args
 * @returns {object}
 */
function proposeAction(deps, args) {
  const active = activeParams(deps.db)
  const base = active?.params ?? DEFAULT_PARAMS
  const candidate = candidateParams(deps.db, args, base)

  const before = readStates(deps.db)
  const beforeVersion = currentVersion(deps.db)
  const beforeRowCount = Number(deps.db.prepare('SELECT COUNT(*) AS n FROM fsrs_params').get().n)

  // Replay under the candidate *without registering it*: `replayUnder` needs a
  // row, so the pure replay is called with the candidate directly.
  const notes = [...before.keys()]
  const after = replayWithParams(deps.db, candidate, 'propose')

  const changed = []
  for (const noteId of notes) {
    const was = before.get(noteId)
    const will = after.get(noteId)
    if (will.reviews === 0) continue // Activation preserves never-reviewed schedules.
    if (!statesEqual({ ...was, paramsVersion: null }, { ...will, paramsVersion: null, lastReviewAt: null })) {
      changed.push({
        noteId,
        dueBefore: was.due,
        dueAfter: will.due,
        stabilityBefore: was.stability,
        stabilityAfter: will.stability,
      })
    }
  }

  // Guard against the one thing this action must never do.
  const afterVersion = currentVersion(deps.db)
  const afterRowCount = Number(deps.db.prepare('SELECT COUNT(*) AS n FROM fsrs_params').get().n)
  const wrote = afterVersion !== beforeVersion || afterRowCount !== beforeRowCount

  const sampleSize = Number.isFinite(Number(args?.sampleSize)) && Number(args.sampleSize) > 0
    ? Math.min(Math.trunc(Number(args.sampleSize)), 10)
    : 3
  return {
    ok: true,
    action: 'propose',
    wrote,
    activeVersion: beforeVersion,
    versions: listParams(deps.db).map(summarizeVersion),
    params: { version: active?.version ?? null, params: base, label: active?.label ?? null },
    proposal: {
      candidate,
      changedCount: changed.length,
      totalNotes: notes.length,
      sample: changed.slice(0, sampleSize),
      // Stated explicitly so the caller cannot mistake this for a switch.
      applied: false,
      noWrite: true,
    },
    message: wrote
      ? '⚠ 试算期间参数表发生了变化（不应发生），请核对。'
      : `试算完成：${changed.length}/${notes.length} 张的排期会变；没有写任何东西（版本未注册、生效版本仍是 ${beforeVersion ?? '无'}）。`,
  }
}

function candidateParams(db, args, base) {
  if (args.version !== undefined) {
    if (args.params !== undefined || args.weights !== undefined) throw new Error('version 与 params/weights 不能同时提供')
    const entry = getParams(db, String(args.version).trim())
    if (!entry) throw new Error(`没有这个参数版本：${args.version}`)
    return sanitizeParams(entry.params)
  }
  if (args.params !== undefined && (!args.params || typeof args.params !== 'object' || Array.isArray(args.params))) {
    throw new Error('params 必须是参数对象')
  }
  for (const key of Object.keys(args.params ?? {})) {
    if (!['requestRetention', 'maximumInterval', 'learningSteps'].includes(key)) throw new Error(`不支持的参数：${key}`)
  }
  return sanitizeParams({ ...base, ...args.params, w: args.weights === undefined ? base.w : args.weights })
}

/** 把天数数组说成人话：0.00694 → "10m"，0.125 → "3h"，1 → "1d"。 */
function formatSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return '关闭（纯 FSRS）'
  return steps.map((day) => {
    const minutes = day * 1440
    const short = value => Number(value.toFixed(6))
    if (minutes < 1) return `${short(day * 86400)}s`
    if (minutes < 60) return `${short(minutes)}m`
    if (day < 1) return `${short(day * 24)}h`
    return `${short(day)}d`
  }).join(' → ')
}

function applyAction(deps, args) {
  if (args.version === undefined && args.weights === undefined && Object.keys(args.params ?? {}).length === 0) {
    throw new Error('请提供要修改的参数，或指定已有 version')
  }
  const candidate = candidateParams(deps.db, args, activeParams(deps.db)?.params ?? DEFAULT_PARAMS)
  const now = deps.now?.() ?? new Date().toISOString()
  const applied = args.version === undefined
    ? applyParams(deps.db, candidate, { now })
    : activateParams(deps.db, String(args.version).trim(), { now })
  const params = activeParams(deps.db)
  return {
    ok: true, action: 'apply', wrote: true, activeVersion: applied.version,
    params, versions: listParams(deps.db).map(summarizeVersion),
    affectedNotes: applied.notes,
    algorithm: candidate.w.length === 34 ? 'FSRS-7' : 'FSRS-4.5',
    message: `已生效：保持率 ${candidate.requestRetention * 100}%，最大间隔 ${candidate.maximumInterval} 天，学习阶梯 ${formatSteps(candidate.learningSteps)}；已检查 ${applied.notes} 张笔记，有评分的排期已重算，原始评分记录保留。`,
  }
}

/**
 * @param {{ version: string, label: string|null, createdAt: string, params: object }} entry
 * @returns {object}
 */
function summarizeVersion(entry) {
  return {
    version: entry.version,
    label: entry.label,
    algorithm: entry.params.w.length === 34 ? 'FSRS-7' : 'FSRS-4.5',
    createdAt: entry.createdAt,
    requestRetention: entry.params.requestRetention,
    maximumInterval: entry.params.maximumInterval,
  }
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderParams(value) {
  if (value?.ok !== true) return '没能读取参数。'
  if (value.action === 'apply') return value.message
  if (value.action === 'propose') {
    const lines = [value.message]
    for (const row of value.proposal?.sample ?? []) {
      lines.push(`  ${row.noteId}: ${row.dueBefore ?? '未排期'} → ${row.dueAfter ?? '未排期'}`)
    }
    return lines.join('\n')
  }
  const lines = [value.message]
  for (const entry of value.versions ?? []) {
    lines.push(`- ${entry.version}${entry.version === value.activeVersion ? '（生效中）' : ''} · 保持率 ${entry.requestRetention} · 登记于 ${entry.createdAt}`)
  }
  return lines.join('\n')
}
