/**
 * `study_review_queue` — 「今天该做哪些」/「接下来几天会压多少」.
 *
 * Read-only by construction: this tool never writes a row. It either lists the
 * queue that is due **now** (the moment comes from the Host, see below) or
 * forecasts how many notes come due each day for the next `previewDays` days.
 *
 * ## Time is injected, never a parameter
 *
 * The user's rule (2026-11-08): "时间一律由宿主注入，工具的入参里没有任何
 * 「当前时间」字段". So the parameter schema has no `at`/`now`/`date` field at
 * all — the only clock is `deps.now()`, which the Host supplies. A model cannot
 * move the schedule by claiming a different "today".
 *
 * @module study-notes/tools/review-queue
 */
import { parseJsonArray as tagsOf } from '../notes.js'
import { receipts, planExercises } from '../fire.js'
import { auditPractice, jointCandidates } from '../study-links.js'
import { addDays, GRADE_LABELS, GRADES, scheduleNext } from '../fsrs.js'
import {
  carryOver,
  consecutiveLapsesFromNewest,
  dayOf,
  planDay,
} from '../schedule.js'
import { activeParams, ensureDefaultParams, getParams, readStates, todaysEvents, previewGrades } from '../review-log.js'
import { defineTool } from './define.js'

/**
 * `limit` 参数的硬顶：10000 张。
 *
 * **它服务的对象是"调用方写错数字"，不是"今天的作业量"**：
 * - 队列默认不设上限（t74），仅在选定队列后应用显式 `limit`；
 * - 这个顶只防「一次要十万张把上下文塞满」这种手滑；
 * - 命中时报 `truncated=true` 并给 dueTotal / returned 两个数，不静默。
 *
 * 不要把它当"每日上限"抄回来——那类默认值已经删了（见 `schedule.js` 头注释）。
 */
export const MAX_QUEUE_LIMIT = 10000

/**
 * `previewDays` 的上限：14 天。
 *
 * **它服务的对象是"预演参数"，不是"推送规则"**：`previewDays` 只是让工具多算
 * 几天的到期量给用户看，与真正给几张无关。给太大会把答案写成长表，所以封顶，
 * 并在描述里写明范围（1–14）。
 */
export const MAX_PREVIEW_DAYS = 14

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: () => string }} deps
 * @returns {object}
 */
export function createReviewQueueTool(deps) {
  return defineTool({
    name: 'study_review_queue',
    description:
      '只读复习队列。默认 FIRe，在所选范围全部到期项中找能共用推理的组合。优先核对合考建议，不必逐张出题。核实建议中的漏项能否用同一段推导考到。仅暂缓本人点选确认整张独立覆盖的到期关联笔记。'
      + '说按原 FSRS 复习就传 mode=fsrs，直接返回原队列。本轮后续查询沿用。limit 在暂缓后生效，无每日上限。'
      + '只按当前到期时间入队；同一张笔记当天再次到期会再次出现，不需要额外参数。'
      + '按本轮要求和出题 skill 练习；需要材料时，用 study_quiz_start 读取要考的 note 及历史角度。'
      + '相关能力可串成长题，零散考点用短题，按本轮要求灵活安排。答后可传 coverage 按实际推理查漏，不改变队列或评分。'
      + '返回里带四档映射（忘了=1 / 勉强=2 / 会了=3 / 太简单=4）与记分方式。'
      + 'previewDays 可以预演接下来几天每天会到期多少张。这个工具不写任何东西；当前时间由宿主注入，参数里没有时间字段。',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['fire', 'fsrs'], description: '默认 fire。按原 FSRS 复习时本轮每次传 fsrs。单张排期及未来预演总按原 FSRS。' },
        questionBudget: { type: 'integer', description: '本轮题量上限，优先于 limit。只建议能共用步骤的直接关系，可少出或分开；独立短问也占一道。' },
        coverage: {
          type: 'array', description: '可选。答后列出相关笔记中各项独立能力，含没练到的。只在能指出学生独立完成的推理时给 evidence，允许一段多用。',
          items: {
            type: 'object', required: ['noteId', 'skill'],
            properties: {
              noteId: { type: 'string' }, skill: { type: 'string' },
              evidence: { type: 'string', description: '学生作答中可核实的依据，给定、提示、绕过或未考的留空。' },
            },
          },
        },
        limit: {
          type: 'integer',
          description: '最多展示几张笔记。不传就全列。FIRe 的检索范围不受此限制；省略 questionBudget 时，用 limit 作为候选题量上限，两者都省略时建议一道。',
        },
        previewDays: {
          type: 'integer',
          description: `预演未来几天（1–${MAX_PREVIEW_DAYS}）：按「今天都答会了」推算每天新增到期数；省略则只给当前队列。`,
        },
        scope: {
          // 宿主接受 oneOf（本地 define.js 的子集校验也放行）；模型既可以给一个字符串，
          // 也可以给数组。空数组/空串 = 不限（见 normalizeScope 的注释）。
          oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
          description:
            '只复习某些知识点根（tag 的第一段）。**用户说「复习凝聚态」就传 scope: "凝聚态"；说「A+B 两门」就传 ["凝聚态","热力学"]；用户没指定范围就不要传**（不传 = 全部）。'
            + '多个根取**并集**（只回这些根下的到期，不是全部）。匹配规则是 tag 前缀：tag「凝聚态/电子状态」属于「凝聚态」，但「凝聚态物理」不属于它（不做模糊包含）。'
            + '重复的根只算一次；**空数组或空串 = 不限（等于不传）**——清空选择通常就是「不限」。'
            + '传了却某个根一条都没有，会单独写「热力学：0 张」，不静默吞。',
        },
        noteId: { type: 'string', description: '只看这一张笔记的排期，并返回当前学习步骤及四档下次到期时间（即使尚未到期）。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          now: { type: 'string' },
          paramsVersion: { type: 'string' },
          fire: { type: 'object', additionalProperties: true },
          dueCount: { type: 'number' },
          returnedCount: { type: 'number' },
          truncated: { type: 'boolean' },
          limit: { type: 'number' },
          remaining: { type: 'number' },
          reason: { type: 'string' },
          consecutiveLapses: { type: 'number' },
          carryOver: { type: 'object', additionalProperties: true },
          // t115：四档映射与记分方式，写进结构里让模型照着做。
          grading: { type: 'object', additionalProperties: true },
          // t116：范围回显，绝不闷着过滤。
          scope: { type: 'object', additionalProperties: true },
          notes: { type: 'array', items: { type: 'object', additionalProperties: true } },
          preview: { type: 'array', items: { type: 'object', additionalProperties: true } },
          readOnly: { type: 'boolean' },
        },
      },
    },
    text: renderQueue,
    execute(args) {
      const now = deps.now?.() ?? new Date().toISOString()
      const version = ensureDefaultParams(deps.db, { now })
      const params = getParams(deps.db, version) ?? activeParams(deps.db)
      const limit = clampLimit(args.limit)
      const noteId = typeof args.noteId === 'string' && args.noteId.trim() !== '' ? args.noteId.trim() : null

      // Every note that is due now, in reading order of urgency.
      //
      // t67：这里原本写着「No LIMIT here」却挂着 `LIMIT 500`——1000 张时真到期 614 张
      // 也只报 500，静默截断。现在真的不截断：SQL 只负责把到期行取全，一天推几张是
      // `planDay()` 的事；答案里 `dueTotal`（真到期总数）与 `returned`（本次返回）
      // 分开报，`truncated` 说明有没有被工具侧的兜底上限挡住。
      // t116/t117：范围是**工具参数**（模型按用户的话决定），不是设置项、也不自动判定。
      // 单根、多根（并集）、不传（全部）三种情况，全部由 normalizeScope 收口。
      const roots = normalizeScope(args.scope)
      const scope = roots.length === 0 ? null : roots
      const dueWhere = `(r.due IS NULL OR r.due <= ?)${noteId === null ? '' : ' AND n.id = ?'}`
      const dueArgs = [now, ...(noteId === null ? [] : [noteId])]
      const rows = deps.db
        .prepare(
          `SELECT n.id, n.title, n.tags, r.due, r.stability, r.difficulty, r.last_grade, r.reviews, r.lapses, r.learning_step
             FROM notes n JOIN review_state r ON r.note_id = n.id
            WHERE ${dueWhere}
            ORDER BY (r.due IS NULL) ASC, r.due ASC, n.updated_at DESC`,
        )
        .all(...dueArgs)
      // 范围过滤：tag **段前缀**匹配（`凝聚态/电子状态` 属于 `凝聚态`；`凝聚态物理` 不属于），
      // 多个根取**并集**。不做模糊包含——模糊匹配会悄悄把「凝聚态物理」也拖进来。
      const formal = scope === null
        ? rows
        : rows.filter((row) => tagsOf(row.tags).some((tag) => scope.some((root) => isUnderScope(tag, root))))
      const useFire = noteId === null && args.mode !== 'fsrs'
      const history = useFire ? receipts(deps.db, formal.map(row => row.id)) : new Map()
      const deferred = []
      const focus = new Map()
      const scopedRows = formal.filter(row => {
        const receipt = history.get(row.id)
        if (!receipt) return true
        const { covered, remaining, until } = receipt
        if (remaining.length) focus.set(row.id, { covered, remaining, until: null })
        if (remaining.length || until <= now) return true
        deferred.push({ noteId: row.id, title: row.title, covered, until })
        return false
      })
      // 每个根各自命中几张：并集里一张 note 可以同时算在两个根下，所以这两个数相加
      // 可能大于并集总数——这是「每个根多少张」，不是「合计」。
      const perRoot = scope === null
        ? []
        : scope.map((root) => ({
          root,
          matched: formal.filter((row) => tagsOf(row.tags).some((tag) => isUnderScope(tag, root))).length,
        }))
      const scopeMatched = scopedRows.length
      const byId = new Map(scopedRows.map((row) => [String(row.id), row]))
      const dueIds = scopedRows.map((row) => String(row.id))

      // Today’s grades are informational; they do not exclude due notes.
      const today = dayOf(now)
      const events = todaysEvents(deps.db, today)
      const consecutiveLapses = consecutiveLapsesFromNewest(events)

      const plan = planDay({ dueNotes: dueIds, limit })
      const selected = plan.notes.map((id) => byId.get(id)).filter((row) => row !== undefined)
      const selectedIds = new Set(plan.notes)
      const unfinished = dueIds.filter((id) => !selectedIds.has(id))
      const carry = carryOver({ unfinished })

      const notes = selected.map((row) => ({
        noteId: String(row.id),
        title: String(row.title),
        tags: tagsOf(row.tags),
        due: row.due ?? null,
        dueText: humanDue(row.due === null || row.due === undefined ? '' : String(row.due), now).text,
        overdue: row.due !== null && String(row.due) <= now,
        stability: Number(row.stability),
        difficulty: Number(row.difficulty),
        reviews: Number(row.reviews),
        ...(focus.has(row.id) ? { focus: focus.get(row.id) } : {}),
      }))

      // A small list is a display choice. Only scope, due state and valid
      // receipts constrain the pool, even if both endpoints are off screen.
      const { edges, candidates } = jointCandidates(deps.db, notes, useFire ? dueIds : plan.notes)
      const questionBudget = Number.isInteger(args.questionBudget) && args.questionBudget > 0 ? args.questionBudget : undefined
      let fire
      if (useFire) {
        const eligible = scopedRows
          .filter(row => row.reviews > 0 && row.learning_step === -1 && !history.get(row.id)?.until)
          .map(row => ({ noteId: row.id, focus: focus.get(row.id) }))
        const budget = questionBudget ?? limit ?? 1
        const practice = planExercises(eligible, edges, budget)
        // No extra bodies, grades or unrelated graph edges in the model context.
        const targets = [practice.suggestion, ...(practice.more ?? [])]
          .filter(Boolean).flatMap(pair => [pair.from, pair.to])
        if (practice.extra) targets.push(practice.extra.noteId)
        const references = targets.filter(id => !selectedIds.has(id))
          .map(noteId => ({ noteId, title: byId.get(noteId).title }))
        fire = { formalDueTotal: formal.length, deferred, eligibleCount: eligible.length, budget, references, ...practice }
      }
      const result = {
        ok: true,
        readOnly: true,
        dueTotal: scopeMatched,
        ...(fire ? { fire } : {}),
        // 回显范围：不传就是「全部」；传了就写出圈到哪几个根、每个根各几张。
        scope: {
          value: scope,
          roots: perRoot,
          text: scope === null ? '范围：全部' : `范围：${scope.join('、')}`,
          matched: formal.length,
          rule: 'tag 段前缀匹配（「凝聚态/电子状态」属于「凝聚态」；「凝聚态物理」不属于），多个根取并集',
          note: scope === null || formal.length > 0
            ? null
            : `没有属于「${scope.join('、')}」的到期 note（今天到期的一共 ${rows.length} 张，都不在这个范围下）。`,
          // 个别根 0 张：单独写出来，不静默吞。
          emptyRoots: perRoot.filter((entry) => entry.matched === 0).map((entry) => `${entry.root}：0 张`),
        },
        now,
        paramsVersion: version,
        day: today,
        // t67：两个数分开——`dueTotal` 是选定队列总数（原到期数另见 fire.formalDueTotal），
        // `dueCount` 是这次参与排期的条数，`returnedCount` 是真正推给用户看的张数。
        // 传了 scope 时，这两个数只在范围内算——否则「到期 20 张、只列 3 张」会被误读成截断。
        dueCount: dueIds.length,
        returnedCount: notes.length,
        // 到期行全部取回（不再 LIMIT 500），所以只有调用方显式给 limit 才会缺行。
        truncated: plan.truncated,
        limit: plan.limit ?? notes.length,
        remaining: unfinished.length,
        reason: plan.reason,
        // 连错次数仍然上报（是历史事实），但它已经不参与"列多少"的决定。
        consecutiveLapses,
        carryOver: {
          carried: carry.carried.length,
          note: carry.note,
        },
        // 档位只有四个，映射写死在返回里，省得模型自己发明第五档。
        grading: {
          how: '用户答完之后调 study_review_record，noteId + grade + confirmed=true；没确认过就别记。',
          scale: Object.entries(GRADE_LABELS).map(([grade, label]) => ({ grade: Number(grade), label })),
        },
        notes,
        candidates,
        ...(questionBudget ? { questionBudget } : {}),
        ...(Array.isArray(args.coverage) ? { coverage: auditPractice(fire ? notes.concat(fire.references) : notes, args.coverage) } : {}),
      }

      if (noteId !== null) {
        result.ratingPreview = previewGrades(deps.db, noteId, now)
      }
      const previewDays = Number(args.previewDays)
      if (Number.isFinite(previewDays) && previewDays > 0 && params !== null) {
        result.preview = forecast(deps.db, params.params, now, Math.min(Math.trunc(previewDays), MAX_PREVIEW_DAYS))
      }
      return result
    },
  })
}

/**
 * "If every note is answered 会了 today, how many come due on each following
 * day?" — a forecast, not a promise: it applies one good grade per note and
 * buckets the resulting `due` by day. Pure arithmetic over stored states.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ requestRetention: number, maximumInterval: number, w: number[] }} params
 * @param {string} now Host-injected instant.
 * @param {number} days
 * @returns {{ day: string, count: number }[]}
 */
function forecast(db, params, now, days) {
  const buckets = new Map()
  for (let offset = 0; offset < days; offset += 1) buckets.set(addDays(now, offset).slice(0, 10), 0)

  const states = readStates(db)
  for (const state of states.values()) {
    const next = scheduleNext({
      state,
      grade: GRADES.GOOD,
      elapsedDays: 0,
      at: now,
      params,
    })
    const day = String(next.state.due ?? '').slice(0, 10)
    if (buckets.has(day)) buckets.set(day, buckets.get(day) + 1)
  }
  // t118：多给人话标签，纯 ISO 日期留给需要精确排查的调用方。
  return [...buckets.entries()].map(([day, count]) => ({ day, count, label: humanDay(day, now) }))
}

/**
 * @param {unknown} value
 * @returns {number}
 */
/**
 * `limit` 只有调用方显式给了才算数：不给就是 `null`（全部列出）。
 *
 * 原来的实现里藏着两个没有出处的数——默认 15 张、硬顶 50 张（t74 删掉）。
 * 现在的上限只防"要十万张把上下文塞满"，而且命中时会报 truncated。
 *
 * @param {unknown} value
 * @returns {number|null}
 */
function clampLimit(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return null
  return Math.min(Math.trunc(number), MAX_QUEUE_LIMIT)
}

/**
 * 日期说人话（t118）。
 *
 * 用户 2026-11-08：「我没看到日期啊」——日期本来就有，但全是
 * `2026-11-11T19:02:15.583Z` 这种机器格式，人看不出「3 天后」。
 *
 * 规则（相对时间一律按宿主注入的 now 算，模型不能自带「今天」）：
 * - 今天 / 明天 / 后天 → 直接用词，不写「+1d」这种内部写法；
 * - 3–7 天内 → 「N 天后（11-11 周三）」，**周几只在 7 天内给**（再远周几没有意义）；
 * - 7 天以上 → 「N 天后（11-11）」，不给周几；
 * - 已过期：1 小时内按分钟、24 小时内按小时、7 天内按天；**超过 7 天写「逾期 N 天」**；
 * - 原始时间戳一律保留在返回里（排查要用），这里只多给一句人话。
 */
export const WEEKDAY_LABELS = Object.freeze(['周日', '周一', '周二', '周三', '周四', '周五', '周六'])

/**
 * 机器本地时区（t120），**全模块只读这一次**。
 *
 * 用户 2026-11-08：「时间的话按照机器本身的时间吧」。宿主注入的仍是 UTC ISO，
 * 但「今天 / 明天 / 周几」必须按**人所在时区**切日历日——伦敦夏天是 UTC+1，
 * 23:30 UTC 已经是本地次日 00:30；按 UTC 硬切会说成「今天」，差一天。
 *
 * `Intl.DateTimeFormat().resolvedOptions().timeZone` 给的就是进程时区（IANA 名）。
 * 取不到就退回 `UTC`——宁可退化成旧行为，也不要抛错让复习队列整个不可用。
 */
export const LOCAL_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

/** 时区 → 日历日格式化器。`en-CA` 的日期形正好是 `YYYY-MM-DD`。 */
const dayFormatters = new Map()

/**
 * 某个瞬间在**指定时区**里的日历日（`YYYY-MM-DD`）。
 *
 * 只在这一处做时区换算：`humanDue` / `humanDay` 都走它，不许各自再调一遍
 * `Intl`——两处各取一次就会出现「队列说今天、回执说明天」。
 *
 * @param {string} instantIso
 * @param {string} [timeZone]
 * @returns {string|null}
 */
export function localDay(instantIso, timeZone = LOCAL_TIME_ZONE) {
  const instant = Date.parse(instantIso)
  if (!Number.isFinite(instant)) return null
  let formatter = dayFormatters.get(timeZone)
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    dayFormatters.set(timeZone, formatter)
  }
  return formatter.format(new Date(instant))
}

/** 一天的毫秒数。 */
const DAY_MS = 24 * 60 * 60 * 1000
/** 分钟/小时换算。 */
const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS

/**
 * @param {string} iso
 * @param {string} now
 * @returns {{ text: string, due: string|null, days: number|null }}
 */
export function humanDue(iso, now) {
  return humanDueIn(iso, now, LOCAL_TIME_ZONE)
}

/**
 * 同 `humanDue`，但时区可以指定——只给探针/测试用，产品路径一律走机器时区。
 *
 * 规则（相对时间一律按宿主注入的 now 算，模型不能自带「今天」）：
 * - 日历日按 **`timeZone` 的本地日**切：今天 / 明天 / 后天；
 * - 3–7 天内 → 「N 天后（11-11 周三）」，周几只在 7 天内给；
 * - 7 天以上 → 「N 天后（11-11）」，不给周几；
 * - 已过期：1 小时内按分钟、24 小时内按小时、7 天内按天；超过 7 天写「逾期 N 天」；
 * - **时长类一律按绝对毫秒差**（时区只影响「哪一天」，不影响「多少小时」）；
 * - 原始时间戳一律保留在返回里（排查要用）。
 *
 * @param {string} iso
 * @param {string} now
 * @param {string} timeZone
 * @returns {{ text: string, due: string|null, days: number|null }}
 */
export function humanDueIn(iso, now, timeZone) {
  if (typeof iso !== 'string' || iso.trim() === '') return { text: '未排期（新）', due: null, days: null }
  const dueMs = Date.parse(iso)
  const nowMs = Date.parse(now)
  if (!Number.isFinite(dueMs) || !Number.isFinite(nowMs)) return { text: iso, due: iso, days: null }

  const dueDay = localDay(iso, timeZone)
  const nowDay = localDay(now, timeZone)
  if (dueDay === null || nowDay === null) return { text: iso, due: iso, days: null }
  const [, month, day] = dueDay.split('-')
  const shortDate = `${month}-${day}`
  // 周几由「本地日历日」推：用 UTC 零点读它的星期，不受夏令时影响。
  const weekday = WEEKDAY_LABELS[new Date(`${dueDay}T00:00:00.000Z`).getUTCDay()]
  const delta = dueMs - nowMs
  const absDays = Math.floor(Math.abs(delta) / DAY_MS)
  const calendarDays = Math.round(
    (Date.parse(`${dueDay}T00:00:00.000Z`) - Date.parse(`${nowDay}T00:00:00.000Z`)) / DAY_MS,
  )

  if (delta > 0 && delta < DAY_MS) {
    const delay = delta < MINUTE_MS ? `${Math.ceil(delta / 1000)} 秒后`
      : delta < HOUR_MS ? minuteDelay(delta)
      : `${Number((delta / HOUR_MS).toFixed(1))} 小时后`
    const clock = new Intl.DateTimeFormat('zh-CN', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(dueMs))
    return { text: `${calendarDays <= 0 ? '今天' : '明天'}（${shortDate}${calendarDays <= 0 ? '' : ` ${weekday}`}）${clock} · ${delay}`, due: iso, days: calendarDays }
  }
  if (delta >= 0) {
    if (calendarDays <= 0) return { text: `今天（${shortDate}）`, due: iso, days: 0 }
    if (calendarDays === 1) return { text: `明天（${shortDate} ${weekday}）`, due: iso, days: 1 }
    if (calendarDays === 2) return { text: `后天（${shortDate} ${weekday}）`, due: iso, days: 2 }
    if (calendarDays <= 7) return { text: `${calendarDays} 天后（${shortDate} ${weekday}）`, due: iso, days: calendarDays }
    return { text: `${calendarDays} 天后（${shortDate}）`, due: iso, days: calendarDays }
  }

  const late = Math.abs(delta)
  if (late < HOUR_MS) {
    const minutes = Math.max(1, Math.round(late / MINUTE_MS))
    return { text: `已到期 ${minutes} 分钟前（${shortDate}）`, due: iso, days: 0 }
  }
  if (late < DAY_MS) {
    const hours = Math.round(late / HOUR_MS)
    return { text: `已到期 ${hours} 小时前（${shortDate}）`, due: iso, days: 0 }
  }
  if (absDays <= 7) return { text: `已到期 ${absDays} 天前（${shortDate}）`, due: iso, days: -absDays }
  return { text: `逾期 ${absDays} 天（${shortDate}）`, due: iso, days: -absDays }
}

/**
 * 预演那一行用的短标签（t118）：「明天」「11-11」，不列纯 ISO 日期。
 *
 * @param {string} day `YYYY-MM-DD`
 * @param {string} now
 * @returns {string}
 */
export function humanDay(day, now) {
  const target = Date.parse(`${String(day).slice(0, 10)}T00:00:00.000Z`)
  // 「今天」按**本地**日历日算（t120）；预演的桶本身仍按 UTC 日切（不在本单范围）。
  const todayDay = localDay(now) ?? String(now).slice(0, 10)
  const today = Date.parse(`${todayDay}T00:00:00.000Z`)
  if (!Number.isFinite(target) || !Number.isFinite(today)) return String(day)
  // 预演里的「今天」是**日历日**，不是「已到期多少小时前」——那是对过去的到期时间的口径。
  const calendarDays = Math.round((target - today) / DAY_MS)
  if (calendarDays <= 0) return '今天'
  if (calendarDays === 1) return '明天'
  if (calendarDays === 2) return '后天'
  return `${calendarDays} 天后`
}

/**
 * 把 `scope` 归一成根的数组（t116/t117）。
 *
 * 接受三种写法：
 * - `undefined` / `null` / `''` / `[]` → `[]`，表示**不限**（等于没传）。
 *   为什么空数组是「不限」而不是「0 张」：用户清空选择通常就是「随便吧」，
 *   而把它解释成「一张都不给」会让人以为复习空了，其实是参数被误解。
 * - 一个字符串：可以带分隔符一起写（`凝聚态、热力学`、`凝聚态,热力学`、
 *   `凝聚态 热力学`），也可以只有一根。
 * - 字符串数组：`['凝聚态', '热力学']`。
 *
 * 重复的根只算一次，顺序按第一次出现（回显时用户能对上自己说的顺序）。
 *
 * @param {unknown} value
 * @returns {string[]}
 */
function normalizeScope(value) {
  const raw = []
  const push = (entry) => {
    if (typeof entry !== 'string') return
    for (const part of entry.split(/[、,，;；\s]+/)) {
      const trimmed = part.trim()
      if (trimmed !== '') raw.push(trimmed)
    }
  }
  if (Array.isArray(value)) for (const entry of value) push(entry)
  else push(value)
  const seen = new Set()
  const roots = []
  for (const root of raw) {
    const normalized = root.replace(/\/+$/, '')
    if (normalized === '' || seen.has(normalized)) continue
    seen.add(normalized)
    roots.push(normalized)
  }
  return roots
}

/**
 * `tag` 是否落在 `scope` 这个根下：**前缀**匹配，按段比较。
 *
 * `凝聚态/电子状态` 属于 `凝聚态`；`凝聚态物理` 不属于——那是另一个根，
 * 模糊包含会把它悄悄算进来，用户就不知道自己在复习什么。
 *
 * @param {string} tag
 * @param {string} scope
 * @returns {boolean}
 */
function isUnderScope(tag, scope) {
  const normalized = scope.replace(/\/+$/, '')
  if (normalized === '') return false
  return tag === normalized || tag.startsWith(`${normalized}/`)
}

function minuteDelay(ms) {
  const seconds = Math.ceil(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const remainder = seconds % 60
  return remainder === 0 ? `${minutes} 分钟后` : `${minutes} 分钟 ${remainder} 秒后`
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderQueue(value) {
  if (value?.ok !== true) return '没能取到复习队列。'
  const ratingLines = (value.ratingPreview?.options ?? []).map(option => `${option.label}：${option.graduating ? '毕业，' : ''}下次 ${humanDue(option.due, value.ratingPreview.at).text}（${option.due}）`)
  const lines = [
    ...ratingLines,
    `${value.scope?.text ?? '范围：全部'}（tag 前缀匹配）｜当前到期 ${value.dueCount} 张，这次列出 ${value.returnedCount} 张${value.truncated ? `（你给的 limit 挡住了剩下的）` : ''}，还有 ${value.remaining} 张没列（宿主时间 ${value.now}，参数版本 ${value.paramsVersion}）。`,
  ]
  if (value.fire) {
    const { formalDueTotal, deferred, eligibleCount, budget, references, suggestion, more = [], extra } = value.fire
    lines.push(`FIRe · 原 FSRS 到期 ${formalDueTotal} 张，已确认暂缓 ${deferred.length} 张。说「按原 FSRS 复习」可看原队列。`)
    lines.push(`全范围可参与合考 ${eligibleCount} 张，本轮最多 ${budget} 题。合考候选 ${suggestion ? 1 + more.length : 0} 组，可来自下方列表以外。只用确实共用推理的组合，缺少联系就单练，不凑数。`)
    for (const item of deferred) lines.push(`暂缓 · ${item.title} 到 ${item.until} [${item.noteId}]`)
    if (suggestion || extra) {
      const title = new Map(value.notes.concat(references).map(n => [n.noteId, n.title]))
      const describe = id => `${title.get(id)} [${id}]`
      if (suggestion) {
        lines.push('先核对以下候选，按图谱方向列出。先读两端，确认后一问确实用到前一步，按本次审题选择和出题篇决定合考或分开，不重复委派。一道题也可以共用推导。答后用 study_quiz_start 的 fire 确认实际覆盖。')
        for (const pair of [suggestion, ...more]) {
          lines.push(`${describe(pair.from)} → ${describe(pair.to)}（${pair.relation}）· 建议主考 ${pair.noteId}`)
          for (const gap of pair.gaps) lines.push(`  ${gap.noteId} 待练 · ${gap.remaining.join('、')}`)
        }
      }
      if (extra) lines.push(`可选独立短问 · ${describe(extra.noteId)} · ${extra.remaining[0]}。单独计题，讲过或跳过不计入。`)
    }
  }
  if (Array.isArray(value.scope?.roots) && value.scope.roots.length > 1) {
    lines.push(`  各根原到期：${value.scope.roots.map((entry) => `${entry.root} ${entry.matched} 张`).join(' · ')}`)
  }
  if (Array.isArray(value.scope?.emptyRoots) && value.scope.emptyRoots.length > 0) {
    lines.push(`  这些根下没有到期：${value.scope.emptyRoots.join('；')}`)
  }
  if (typeof value.scope?.note === 'string') lines.push(value.scope.note)

  if (value.carryOver?.carried > 0) lines.push(value.carryOver.note)
  lines.push('')
  if (value.questionBudget && !value.fire) lines.push(`本轮希望练 ${value.questionBudget} 道。练不完的保留，不为凑数拼题。`)
  const shown = (value.notes ?? []).slice(0, 10)
  for (const [index, note] of shown.entries()) {
    const when = note.dueText ?? (note.due === null ? '未排期（新）' : note.due)
    const tags = Array.isArray(note.tags) && note.tags.length > 0 ? ` · ${note.tags.join(' / ')}` : ''
    lines.push(`${index + 1}. ${note.title}${tags} · ${when} [${note.noteId}]`)
    if (note.focus) lines.push(`已独立完成 ${note.focus.covered.join('、')}，优先补 ${note.focus.remaining.join('、')}`)
  }
  if ((value.notes ?? []).length > shown.length) lines.push(`…还有 ${value.notes.length - shown.length} 张没列出来`)
  if (shown.length > 0) lines.push('', '按本轮要求和出题 skill 选主考点。用 study_quiz_start 取材料、已考角度和图谱线索。到期时间不决定合考。')
  if (value.candidates?.length) {
    // The structured result is complete. Only render links touching this preview.
    const visible = new Set(shown.map(n => n.noteId))
    const local = value.candidates.filter(c => c.members
      ? c.members.some(id => visible.has(id))
      : visible.has(c.from) || visible.has(c.to))
    if (local.length) lines.push('以下只列本次到期项间的联系。按主考点查图谱，相关性由具体解题步骤判断。')
    for (const edge of local) {
      lines.push(edge.members ? `同标签线索 ${edge.leaf} · ${edge.members.join(' / ')}` : `${edge.from} → ${edge.to} ${edge.relation}`)
    }
    if (local.length < value.candidates.length) lines.push(`其他笔记另有 ${value.candidates.length - local.length} 组候选，可按范围查看。`)
  }
  if (value.coverage) {
    lines.push('仅核对当前队列内提交的能力及证据，未列出的能力仍未知，不自动评分。')
    let unseen = 0
    for (const { noteId, supported, pending } of value.coverage) {
      if (!supported.length && !pending.length) unseen++
      else lines.push(`${noteId} · 有证据 ${supported.map(t => t.skill).join('、') || '无'} · 待练 ${pending.join('、') || '请核实是否遗漏'}`)
    }
    if (unseen) lines.push(`另有 ${unseen} 张未核对，继续保留。`)
  }
  if (value.grading !== undefined) {
    const scale = (value.grading.scale ?? []).map((entry) => `${entry.label}=${entry.grade}`).join(' / ')
    lines.push('', `判分：${scale}；${value.grading.how}`)
  }
  if (Array.isArray(value.preview) && value.preview.length > 0) {
    lines.push('', '按「今天都答会了」预演：')
    for (const row of value.preview) {
      const short = String(row.day).slice(5)
      lines.push(`  ${row.label ?? row.day} ${row.count} 张（${short}）`)
    }
  }
  return lines.join('\n')
}
