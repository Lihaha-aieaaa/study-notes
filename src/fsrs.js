/**
 * FSRS scheduling math — the pure half of the parameter-changing skeleton.
 *
 * ## Why this file has no clock and no database
 *
 * The user's decision (2026-11-08) is that **changing parameters must work,
 * fitting them from history must not**. That makes the schedule a *pure
 * function of (history, parameter version)*: every value here is computed from
 * explicit inputs, so replaying the same ledger under the same parameters twice
 * must produce byte-identical results, and a future "now" can never leak in and
 * change yesterday's answer. `at` (a review timestamp) is an argument, never
 * `Date.now()`; `due` is derived from that argument.
 *
 * ## What is modelled
 *
 * FSRS-7 supplies the default memory model and intervals. Historical 17-weight
 * parameter sets retain their FSRS-4.5 interpretation. Only the four grades exist (忘了 / 勉强 /
 * 会了 / 太简单), which is what the plugin's review flow offers.
 *
 * @module study-notes/fsrs
 */

import {
  FSRS7Algorithm, FSRS7_DEFAULT_WEIGHTS, FSRS7_MODEL_BOUNDS, checkFSRS7Parameters,
} from './vendor/fsrs/fsrs7.js'

/** The four grades a review can record, in the order the UI shows them. */
export const GRADES = Object.freeze({
  AGAIN: 1, // 忘了
  HARD: 2, // 勉强
  GOOD: 3, // 会了
  EASY: 4, // 太简单
})

/** Grade -> label, for messages and tests. */
export const GRADE_LABELS = Object.freeze({ 1: '忘了', 2: '勉强', 3: '会了', 4: '太简单' })

export const DEFAULT_WEIGHTS = Object.freeze([...FSRS7_DEFAULT_WEIGHTS])
export const DEFAULT_PARAMS_VERSION = 'fsrs-7-default'
export const LEGACY_PARAMS_VERSION = 'fsrs-4.5-default'

/** Anki's default initial learning steps, in days: 1m then 10m.
 * Source: ankitects/anki rslib/src/deckconfig/mod.rs (learn_steps).
 * User chose native step progression on 2026-11-17; durations remain editable.
 */
export const DEFAULT_LEARNING_STEP_DAYS = Object.freeze([1 / 1440, 10 / 1440])

export const DEFAULT_PARAMS = Object.freeze({
  requestRetention: 0.9,
  maximumInterval: 36500,
  learningSteps: DEFAULT_LEARNING_STEP_DAYS,
  w: DEFAULT_WEIGHTS,
})

/** FSRS-4.5 constants for the forgetting curve. */
const DECAY = -0.5
const FACTOR = 19 / 81

/** Thrown for anything the caller should relay verbatim. */
export class FsrsError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message)
    this.name = 'FsrsError'
    this.code = code
  }
}

/**
 * Validate and copy one parameter set.
 *
 * A parameter set is data the user can edit (the parameter tool exposes it),
 * so everything is checked here instead of failing halfway through a replay.
 *
 * @param {unknown} input
 * @returns {{ requestRetention: number, maximumInterval: number, w: number[] }}
 */
export function sanitizeParams(input) {
  const record = typeof input === 'object' && input !== null ? input : {}
  const w = Array.isArray(record.w) ? record.w.map(Number) : null
  if (w === null || ![17, DEFAULT_WEIGHTS.length].includes(w.length) || w.some((value) => !Number.isFinite(value))) {
    throw new FsrsError('参数 w 必须是 17 个有限数字（FSRS-4.5）或 34 个有限数字（FSRS-7）', 'bad-weights')
  }
  if (w.length === DEFAULT_WEIGHTS.length) {
    try {
      checkFSRS7Parameters(w)
    } catch {
      throw new FsrsError('FSRS-7 权重超出模型允许范围', 'bad-weights')
    }
  }
  const requestRetention = Number(record.requestRetention ?? DEFAULT_PARAMS.requestRetention)
  if (!(requestRetention > 0 && requestRetention < 1)) {
    throw new FsrsError('requestRetention 必须在 (0, 1) 之间', 'bad-retention')
  }
  const maximumInterval = Number(record.maximumInterval ?? DEFAULT_PARAMS.maximumInterval)
  if (!(maximumInterval >= 1 && Number.isFinite(maximumInterval))) {
    throw new FsrsError('maximumInterval 必须 ≥ 1 天', 'bad-max-interval')
  }
  return { requestRetention, maximumInterval, learningSteps: sanitizeLearningSteps(record.learningSteps), w }
}

/**
 * The starting state of a note that has never been reviewed.
 *
 * @param {{ preset?: 'read'|'quiz' }} [options]
 * @returns {{ stability: number, difficulty: number, due: string|null, lastGrade: number|null, reviews: number, lapses: number, preset: string, lastReviewAt: string|null, paramsVersion: string|null }}
 */
export function initialState(options = {}) {
  return {
    learningStep: options.learningStep ?? 0,
    goodCount: 0,
    stability: 0,
    stabilityFast: 0,
    difficulty: 0,
    due: null,
    lastGrade: null,
    reviews: 0,
    lapses: 0,
    preset: options.preset ?? 'quiz',
    lastReviewAt: null,
    paramsVersion: null,
  }
}

/**
 * Probability of recall after `elapsedDays` at stability `stability`.
 *
 * @param {number} stability
 * @param {number} elapsedDays
 * @returns {number} In [0, 1].
 */
export function retrievability(stability, elapsedDays) {
  const s = Number(stability)
  const t = Math.max(0, Number(elapsedDays) || 0)
  if (!(s > 0)) return 0
  return Math.pow(1 + (FACTOR * t) / s, DECAY)
}

/**
 * Difficulty for a first rating (FSRS-4.5: linear in the grade, clamped to
 * [1, 10] where 1 is easy and 10 is hard).
 *
 * @param {number} grade 1–4
 * @param {number[]} w
 * @returns {number} In [1, 10].
 */
function initialDifficulty(grade, w) {
  return clamp(w[4] - (grade - 3) * w[5], 1, 10)
}

function usesFsrs7(params) {
  return params?.w?.length === DEFAULT_WEIGHTS.length
}

/** Read one configured step (never a review-count index). */
export function learningStepDays(index, steps = DEFAULT_LEARNING_STEP_DAYS) {
  return Number.isInteger(index) && index >= 0 && index < steps.length ? steps[index] : null
}

/** Editable Anki steps; numeric days or duration strings. Empty = direct FSRS. */
export function sanitizeLearningSteps(input) {
  if (input === undefined) return [...DEFAULT_LEARNING_STEP_DAYS]
  if (!Array.isArray(input)) throw new FsrsError('learningSteps 必须是数组', 'bad-learning-steps')
  const days = input.map((raw) => {
    if (typeof raw === 'number') return raw
    const text = String(raw ?? '').trim().toLowerCase()
    const match = /^([0-9]*\.?[0-9]+)\s*(s|m|h|d)$/.exec(text)
    if (match === null) throw new FsrsError(`认不出这个阶梯：${raw}（写 10m / 3h / 1d 或天数）`, 'bad-learning-steps')
    const value = Number(match[1])
    const unit = { s: 86400, m: 1440, h: 24, d: 1 }[match[2]]
    return value / unit
  })
  for (const day of days) {
    if (!(day > 0 && day <= 4)) throw new FsrsError('学习阶梯必须在 0–4 天之间', 'bad-learning-steps')
  }
  return days
}

function dailyInterval(raw, params) {
  return Math.max(1, Math.min(Math.round(raw), Math.round(params.maximumInterval)))
}

/** FSRS-7 keeps native fractional days; legacy FSRS-4.5 keeps daily intervals. */
export function intervalDaysFor(memory, params) {
  if (usesFsrs7(params)) {
    const model = new FSRS7Algorithm(params.w, FSRS7_MODEL_BOUNDS)
    return Math.min(model.next_interval(memory, params.requestRetention), params.maximumInterval)
  }
  const s = Number(typeof memory === 'object' ? memory?.stability : memory)
  if (!(s > 0)) return 1
  return dailyInterval((s / FACTOR) * (Math.pow(params.requestRetention, 1 / DECAY) - 1), params)
}

/**
 * Apply one grade to one state. **Pure**: all inputs are explicit, no clock.
 *
 * @param {{
 *   state: ReturnType<typeof initialState>,
 *   grade: number,
 *   elapsedDays: number,
 *   at: string,
 *   params: ReturnType<typeof sanitizeParams>,
 *   paramsVersion?: string|null,
 * }} input
 * @returns {{ state: ReturnType<typeof initialState>, intervalDays: number, retrievability: number }}
 */
export function scheduleNext(input) {
  const params = input.params
  let grade = Math.trunc(Number(input.grade))
  if (!Object.hasOwn(GRADE_LABELS, grade)) {
    throw new FsrsError(`评分必须是 1–4（忘了/勉强/会了/太简单），收到 ${input.grade}`, 'bad-grade')
  }
  const at = String(input.at ?? '')
  if (at === '') throw new FsrsError('复习时间（at）必须由外层注入', 'missing-at')

  const previous = input.state ?? initialState()
  let learningStep = previous.learningStep ?? (previous.reviews > 0 ? -1 : 0)
  let goodCount = previous.goodCount ?? 0
  const steps = sanitizeLearningSteps(params.learningSteps)
  if (learningStep >= 0 && steps.length > 0) {
    learningStep = Math.min(learningStep, steps.length - 1)
    let intervalDays = null
    if (grade === GRADES.AGAIN) {
      learningStep = 0
      goodCount = 0
      intervalDays = steps[0]
    } else if (grade === GRADES.HARD) {
      intervalDays = learningStep > 0 ? steps[learningStep]
        : steps.length > 1 ? (steps[0] + steps[1]) / 2 : Math.min(steps[0] * 1.5, steps[0] + 1)
      // Anki rounds first-step Hard delays longer than a day to whole days.
      if (learningStep === 0 && intervalDays > 1) intervalDays = Math.round(intervalDays)
    } else if (grade === GRADES.GOOD) {
      goodCount += 1
      learningStep += 1
      intervalDays = learningStepDays(learningStep, steps)
    }
    if (intervalDays !== null) {
      return { state: { ...previous, learningStep, goodCount, due: addDays(at, intervalDays),
        lastGrade: grade, reviews: previous.reviews + 1, lastReviewAt: at,
        paramsVersion: input.paramsVersion ?? previous.paramsVersion ?? null },
        intervalDays, retrievability: null }
    }
    // User override: both Good/Easy graduation initialise FSRS with GOOD.
    // The immutable event still records the button the user actually chose.
    grade = GRADES.GOOD
  }
  learningStep = -1
  const w = params.w
  const elapsedDays = Math.max(0, Number(input.elapsedDays) || 0)
  const firstReview = previous.reviews === 0 || !(previous.stability > 0)

  if (usesFsrs7(params)) {
    const model = new FSRS7Algorithm(w, FSRS7_MODEL_BOUNDS)
    if (!firstReview && !(previous.stabilityFast > 0)) {
      throw new FsrsError('缺少 FSRS-7 记忆状态，需要从评分记录重算。', 'missing-fast-stability')
    }
    const memory = model.next_state(firstReview ? null : previous, elapsedDays, grade)
    const intervalDays = Math.min(model.next_interval(memory, params.requestRetention), params.maximumInterval)
    return {
      state: {
        ...memory,
        learningStep, goodCount,
        due: addDays(at, intervalDays),
        lastGrade: grade,
        reviews: previous.reviews + 1,
        lapses: previous.lapses + Number(!firstReview && grade === GRADES.AGAIN),
        preset: previous.preset ?? 'quiz',
        lastReviewAt: at,
        paramsVersion: input.paramsVersion ?? previous.paramsVersion ?? null,
      },
      intervalDays,
      retrievability: firstReview ? null : round(model.curve(elapsedDays, previous).retrievability),
    }
  }

  let stability
  let difficulty
  let lapses = previous.lapses
  const recalled = grade > GRADES.AGAIN

  if (firstReview) {
    stability = Math.max(0.1, w[grade - 1])
    difficulty = initialDifficulty(grade, w)
  } else {
    const r = retrievability(previous.stability, elapsedDays)
    const d = clamp(previous.difficulty, 1, 10)
    const nextDifficulty = w[7] * initialDifficulty(GRADES.EASY, w) + (1 - w[7]) * (d - w[6] * (grade - 3))
    difficulty = clamp(nextDifficulty, 1, 10)
    if (recalled) {
      const hardPenalty = grade === GRADES.HARD ? w[15] : 1
      const easyBonus = grade === GRADES.EASY ? w[16] : 1
      const growth = Math.exp(w[8])
        * (11 - d)
        * Math.pow(previous.stability, -w[9])
        * (Math.exp((1 - r) * w[10]) - 1)
        * hardPenalty
        * easyBonus
      stability = Math.max(0.1, previous.stability * (1 + growth))
    } else {
      const afterLapse = w[11]
        * Math.pow(d, -w[12])
        * (Math.pow(previous.stability + 1, w[13]) - 1)
        * Math.exp((1 - r) * w[14])
      stability = Math.max(0.1, afterLapse)
      lapses += 1
    }
  }

  const intervalDays = intervalDaysFor(stability, params)
  return {
    state: {
      learningStep, goodCount,
      stability: round(stability),
      stabilityFast: 0,
      difficulty: round(difficulty),
      due: addDays(at, intervalDays),
      lastGrade: grade,
      reviews: previous.reviews + 1,
      lapses,
      preset: previous.preset ?? 'quiz',
      lastReviewAt: at,
      paramsVersion: input.paramsVersion ?? previous.paramsVersion ?? null,
    },
    intervalDays,
    retrievability: firstReview ? null : round(retrievability(previous.stability, elapsedDays)),
  }
}

/** Resolve explicit correction chains; distinct reviews never collapse by date.
 * Corrections keep the original review's id/time/order, replacing only its grade.
 */
export function effectiveReviewEvents(events) {
  const roots = new Map()
  const effective = new Map()
  const ordered = events.map((event, index) => ({ ...event, __key: event.id ?? `input-${index}` }))
    .sort((a, b) => Number(a.id ?? 0) - Number(b.id ?? 0))
  for (const event of ordered) {
    if (event.corrects != null) {
      const root = roots.get(event.corrects)
      const original = effective.get(root)
      if (!original || original.noteId !== event.noteId || original.at !== event.at) {
        throw new FsrsError('评分更正对应的历史记录不完整或不匹配', 'incomplete-history')
      }
      roots.set(event.__key, root)
      effective.set(root, { ...original, grade: event.grade })
    } else {
      roots.set(event.__key, event.__key)
      const { __key, ...review } = event
      effective.set(event.__key, review)
    }
  }
  return [...effective.values()]
}

/**
 * Replay a whole ledger under one parameter version. **Pure**.
 *
 * Determinism requirements this satisfies:
 *  - events are sorted by (at, id) before applying, so input order does not
 *    change the result;
 *  - no clock: every `due` comes from an event's own `at`;
 *  - no database: notes/events/params are plain values.
 *
 * @param {{
 *   notes: (string|{ noteId: string, preset?: string })[],
 *   events: { id?: number, noteId: string, at: string, grade: number }[],
 *   params: ReturnType<typeof sanitizeParams>,
 *   paramsVersion?: string|null,
 * }} input
 * @returns {Map<string, ReturnType<typeof initialState>>} noteId -> state, in note order.
 */
export function replay(input) {
  const params = input.params
  const version = input.paramsVersion ?? null
  const states = new Map()
  for (const entry of input.notes ?? []) {
    const noteId = typeof entry === 'string' ? entry : entry.noteId
    if (typeof noteId !== 'string' || noteId === '') continue
    states.set(noteId, initialState(typeof entry === 'string' ? {} : { preset: entry.preset, learningStep: entry.learningStep }))
  }

  const ordered = effectiveReviewEvents([...(input.events ?? [])])
    .map((event, index) => ({ ...event, __index: index }))
    .sort((a, b) => {
      const byTime = String(a.at).localeCompare(String(b.at))
      if (byTime !== 0) return byTime
      const byId = Number(a.id ?? 0) - Number(b.id ?? 0)
      if (byId !== 0) return byId
      return a.__index - b.__index
    })

  const started = new Set()
  for (const event of ordered) {
    const previous = states.get(event.noteId)
    // Events for a note that no longer exists are history of a deleted note:
    // they do not create a state (replay is about the notes we still have).
    if (previous === undefined) continue
    if (!started.has(event.noteId)) {
      // Pre-v16 ledgers already fed every rating into FSRS. Do not reinterpret
      // those events as new learning when parameters change or grades are corrected.
      if (event.stateBefore) previous.learningStep = event.stateBefore.learningStep ?? -1
      started.add(event.noteId)
    }
    const elapsedDays = previous.lastReviewAt === null ? 0 : daysBetween(previous.lastReviewAt, String(event.at), params)
    const next = scheduleNext({
      state: previous,
      grade: event.grade,
      elapsedDays,
      at: String(event.at),
      params,
      paramsVersion: version,
    })
    states.set(event.noteId, next.state)
  }
  return states
}

/**
 * Deep equality over the scheduling fields `replay` produces.
 *
 * Used by the rollback test: "switch back and replay" must reproduce the state
 * field for field, so this compares every field instead of one number.
 *
 * @param {object|null|undefined} a
 * @param {object|null|undefined} b
 * @returns {boolean}
 */
export function statesEqual(a, b) {
  if (a === undefined || a === null || b === undefined || b === null) return a === b
  const keys = ['learningStep', 'goodCount', 'stability', 'stabilityFast', 'difficulty', 'due', 'lastGrade', 'reviews', 'lapses', 'preset', 'lastReviewAt', 'paramsVersion']
  return keys.every((key) => a[key] === b[key])
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/**
 * @param {number} value
 * @returns {number}
 */
function round(value) {
  return Math.round(value * 10000) / 10000
}

/**
 * Elapsed days between two ISO instants (UTC), never negative.
 *
 * @param {string} fromIso
 * @param {string} toIso
 * @returns {number}
 */
export function daysBetween(fromIso, toIso, params) {
  const from = Date.parse(fromIso)
  const to = Date.parse(toIso)
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return 0
  const days = (to - from) / 86400000
  return usesFsrs7(params) ? days : round(days)
}

/**
 * `at` + `days`, as an ISO-8601 UTC string. Pure arithmetic — no clock read.
 *
 * @param {string} atIso
 * @param {number} days
 * @returns {string}
 */
export function addDays(atIso, days) {
  const base = Date.parse(atIso)
  if (!Number.isFinite(base)) throw new FsrsError(`不是有效时间：${atIso}`, 'bad-at')
  return new Date(base + Math.round(days * 86400000)).toISOString()
}
