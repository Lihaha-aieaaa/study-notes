/**
 * Session token usage — read from the Host, never estimated by this plugin.
 *
 * "这个会话花了多少 token" has one authoritative answer in this Host, and a
 * second number that looks similar but is not it. They must not be mixed:
 *
 *  1. **Cumulative spend** — what the provider actually reported for every
 *     model call in this session. The Host folds it into the per-session
 *     projection **`tokenUsage`** registered by `@deepseek-ai/dsh-token-meter`
 *     (`lib/index.js:393-421`, `key: "tokenUsage"`, `stateVersion: 2`):
 *
 *         { totals: { uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
 *           last:   { turn, step, buckets } | null }
 *
 *     Read it with `ctx.sessionProjections.stateOf(session, 'tokenUsage')`.
 *     It is a replay fold, not a sum of raw events, and the rule is measured
 *     (`scripts/verify-usage.mjs`, `scripts/usage-probe-record.json`):
 *
 *       - the same turn/step settling again with a different sample
 *         **replaces** the earlier one (`addReplacing`, `lib/index.js:333-338`
 *         + the `state.last` match at `:411-414`);
 *       - the same turn/step settling again with an identical sample is a
 *         no-op (`bucketsEqual`, `:412`);
 *       - an `llm/retry-started` clears the replacement slot, so the retried
 *         attempt **adds** — that attempt really ran and really cost tokens;
 *       - a different step always adds.
 *
 *     So a hand-rolled sum over `assistant/message` events over-counts the
 *     replay/re-settlement case (measured: 330 vs 220 in the probe). That is
 *     why the projection is the primary source here and the log walk is only
 *     the labelled fallback.
 *
 *  2. **Context pressure** — how many tokens the *next* request would carry:
 *     `ctx.tokenMeter.measure(session)` → `totalTokens`
 *     (= `baseline.tokens + surfaceDeltaTokens`, `lib/index.js:761`). It drops
 *     when the session compacts, so it is not "spent". Reported separately and
 *     labelled as pressure.
 *
 * Everything is optional and defended: a Host without the projection still
 * gets a labelled log-sum, a Host without `tokenMeter` still gets real spend,
 * and a session this process does not hold yields "拿不到" — never a zero.
 *
 * @module study-notes/usage
 */

/** Same-origin path of the usage endpoint. */
export const USAGE_PATH = '/study-notes/usage'

/** Projection key registered by `@deepseek-ai/dsh-token-meter`. */
export const TOKEN_USAGE_PROJECTION = 'tokenUsage'

/** How each step is classified for the by-action split. */
export const STEP_KINDS = Object.freeze(['answer', 'tool', 'mixed'])

/**
 * A zeroed totals record, in the shape every path of this module returns.
 *
 * The four buckets mirror the Host's own `zeroBuckets()`; `inputTokens` and
 * `totalTokens` are derived so callers do not each re-add them.
 *
 * @returns {{ uncachedInputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number, reasoningTokens: number, inputTokens: number, totalTokens: number }}
 */
export function emptyTotals() {
  return {
    uncachedInputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    inputTokens: 0,
    totalTokens: 0,
  }
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function numberOr0(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Turn the Host's durable buckets into the totals shape.
 *
 * The four buckets are disjoint by construction (`bucketsFrom` maps the
 * provider's `inputTokens` onto `uncachedInputTokens`), so the four add up;
 * the cache counters are not a second copy of the input.
 *
 * @param {{ uncachedInputTokens?: number, outputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number } | undefined} buckets
 * @returns {ReturnType<typeof emptyTotals>}
 */
export function totalsFromBuckets(buckets) {
  const uncachedInputTokens = numberOr0(buckets?.uncachedInputTokens)
  const outputTokens = numberOr0(buckets?.outputTokens)
  const cacheReadTokens = numberOr0(buckets?.cacheReadTokens)
  const cacheWriteTokens = numberOr0(buckets?.cacheWriteTokens)
  return {
    uncachedInputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens: 0,
    inputTokens: uncachedInputTokens + cacheReadTokens + cacheWriteTokens,
    totalTokens: uncachedInputTokens + cacheReadTokens + cacheWriteTokens + outputTokens,
  }
}

/**
 * Add one provider `TokenUsage` into a totals record (log-walk fallback).
 *
 * `totalTokens` is the provider's own figure when it reports one, otherwise
 * input + output. Cache counters are reported alongside; they are already part
 * of the provider's `inputTokens` on most routes, so adding them into the
 * total a second time would overstate the bill.
 *
 * @param {ReturnType<typeof emptyTotals>} totals Mutated in place.
 * @param {{ inputTokens?: number, outputTokens?: number, totalTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number, reasoningTokens?: number } | undefined} usage
 * @returns {void}
 */
export function addUsage(totals, usage) {
  if (usage === undefined || usage === null) return
  const input = numberOr0(usage.inputTokens)
  const output = numberOr0(usage.outputTokens)
  const cacheRead = numberOr0(usage.cacheReadTokens)
  const cacheWrite = numberOr0(usage.cacheWriteTokens)
  totals.uncachedInputTokens += input
  totals.outputTokens += output
  totals.cacheReadTokens += cacheRead
  totals.cacheWriteTokens += cacheWrite
  totals.reasoningTokens += numberOr0(usage.reasoningTokens)
  totals.inputTokens += input
  totals.totalTokens += numberOr0(usage.totalTokens) || input + output
}

/**
 * Classify one assistant step by what it emitted.
 *
 * This splits **provider-reported** usage by action; it does not re-price
 * anything. A step that only called tools reads as "tool", one that only wrote
 * an answer reads as "answer", one that did both reads as "mixed".
 *
 * @param {readonly { type?: string }[] | undefined} blocks
 * @returns {'answer' | 'tool' | 'mixed'}
 */
export function classifyStep(blocks) {
  let toolCalls = 0
  let textBlocks = 0
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'tool-call') toolCalls += 1
    else if (block.type === 'text' || block.type === 'reasoning') textBlocks += 1
  }
  if (toolCalls > 0 && textBlocks > 0) return 'mixed'
  if (toolCalls > 0) return 'tool'
  return 'answer'
}

/**
 * The session's own events: its full log for a normal session, and only its
 * own (not the inherited prefix) for a fork.
 *
 * @param {{ ownEvents?: () => readonly any[], snapshotEvents?: () => readonly any[] }} session
 * @returns {readonly any[]}
 */
export function sessionEvents(session) {
  if (typeof session?.ownEvents === 'function') return session.ownEvents()
  if (typeof session?.snapshotEvents === 'function') return session.snapshotEvents()
  return []
}

/**
 * Walk the session log: per-call settlement counts and the by-action split.
 *
 * Kept separate from the authoritative totals because a log walk cannot see
 * retry replacement — `readTokenUsageProjection()` is tried first, and this
 * walk's total is used only when the projection is absent. Its `byKind` is
 * still the tool for "按动作分", with `splitReconciles` telling the caller
 * whether the grouping agrees with the authoritative total.
 *
 * Pure: takes anything with `ownEvents()`/`snapshotEvents()` and an optional
 * `id`, so it can be exercised without a live Host.
 *
 * @param {{ id?: string, ownEvents?: Function, snapshotEvents?: Function }} session
 * @returns {{
 *   sessionId: string | undefined,
 *   calls: number,
 *   withUsage: number,
 *   withoutUsage: number,
 *   totals: ReturnType<typeof emptyTotals>,
 *   byKind: Record<'answer'|'tool'|'mixed', { calls: number, totals: ReturnType<typeof emptyTotals> }>,
 *   last: { inputTokens: number, outputTokens: number, totalTokens: number } | null,
 *   events: number,
 * }}
 */
export function summarizeUsage(session) {
  const byKind = {
    answer: { calls: 0, totals: emptyTotals() },
    tool: { calls: 0, totals: emptyTotals() },
    mixed: { calls: 0, totals: emptyTotals() },
  }
  const totals = emptyTotals()
  let calls = 0
  let withUsage = 0
  let withoutUsage = 0
  let last = null

  const events = sessionEvents(session)
  for (const event of events) {
    if (event === null || typeof event !== 'object' || event.type !== 'assistant/message') continue
    calls += 1
    const data = event.data ?? {}
    const usage = data.usage
    const kind = classifyStep(data.message?.content)
    byKind[kind].calls += 1
    if (usage === undefined || usage === null) {
      withoutUsage += 1
      continue
    }
    withUsage += 1
    addUsage(totals, usage)
    addUsage(byKind[kind].totals, usage)
    last = {
      inputTokens: numberOr0(usage.inputTokens),
      outputTokens: numberOr0(usage.outputTokens),
      totalTokens: numberOr0(usage.totalTokens) || numberOr0(usage.inputTokens) + numberOr0(usage.outputTokens),
    }
  }

  return {
    sessionId: typeof session?.id === 'string' ? session.id : undefined,
    calls,
    withUsage,
    withoutUsage,
    totals,
    byKind,
    last,
    events: events.length,
  }
}

/**
 * Read the Host's durable `tokenUsage` projection for one session.
 *
 * `stateOf` folds the log on first touch and returns the live state object;
 * a Host without `sessionProjections` (or without the unit registered) answers
 * `undefined`, which is a capability gap to report — not a zero.
 *
 * @param {{ stateOf?: (session: any, key: string) => any } | undefined} projections `ctx.sessionProjections`.
 * @param {any} session
 * @returns {{ available: true, state: any } | { available: false, reason: string, detail?: string }}
 */
export function readTokenUsageProjection(projections, session) {
  if (projections === undefined || projections === null || typeof projections.stateOf !== 'function') {
    return { available: false, reason: 'no-session-projections' }
  }
  try {
    const state = projections.stateOf(session, TOKEN_USAGE_PROJECTION)
    if (state === undefined || state === null) return { available: false, reason: 'no-tokenUsage-projection' }
    return { available: true, state }
  } catch (error) {
    return {
      available: false,
      reason: 'projection-failed',
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Read the Host's request-pressure measurement, or explain why it is missing.
 *
 * `measure()` is O(surface) and touches the session log, so a failure here
 * must never take the spend figure down with it: every path returns a value.
 *
 * @param {{ measure(session: any): any } | undefined} meter `ctx.tokenMeter`.
 * @param {any} session
 * @returns {{ available: true, totalTokens: number, baselineKind: string, baselineTokens: number, surfaceTokens: number, surfaceDeltaTokens: number, logRevision: number } | { available: false, reason: string, detail?: string }}
 */
export function readPressure(meter, session) {
  if (meter === undefined || meter === null || typeof meter.measure !== 'function') {
    return { available: false, reason: 'no-token-meter' }
  }
  try {
    const measurement = meter.measure(session)
    if (measurement === null || typeof measurement !== 'object') return { available: false, reason: 'no-measurement' }
    return {
      available: true,
      totalTokens: numberOr0(measurement.totalTokens),
      baselineKind: typeof measurement.baseline?.kind === 'string' ? measurement.baseline.kind : 'none',
      baselineTokens: numberOr0(measurement.baseline?.tokens),
      surfaceTokens: numberOr0(measurement.surfaceTokens),
      surfaceDeltaTokens: numberOr0(measurement.surfaceDeltaTokens),
      logRevision: numberOr0(measurement.logRevision),
    }
  } catch (error) {
    return { available: false, reason: 'measure-failed', detail: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Build the whole usage report for one session id.
 *
 * Never throws: a missing session, a missing projection, a missing meter and a
 * broken `measure` all come back as data the UI can print verbatim.
 *
 * @param {{
 *   getAgent?: (sessionId: string) => any,
 *   getProjections?: () => any,
 *   getMeter?: () => any,
 * }} seams
 * @param {string | undefined} sessionId
 * @returns {{
 *   ok: boolean,
 *   available: boolean,
 *   sessionId: string | undefined,
 *   code?: string,
 *   message?: string,
 *   spent?: any,
 *   pressure?: ReturnType<typeof readPressure>,
 * }}
 */
export function usageReport(seams, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    return {
      ok: false,
      available: false,
      sessionId: undefined,
      code: 'missing-session',
      message: '拿不到：这次请求没有带会话 id',
    }
  }
  let agent
  try {
    agent = seams?.getAgent?.(sessionId)
  } catch {
    agent = undefined
  }
  if (agent === undefined || agent === null) {
    return {
      ok: false,
      available: false,
      sessionId,
      code: 'unknown-session',
      message: '拿不到：这个会话不在当前宿主进程里',
    }
  }
  const session = agent.session ?? agent
  const walk = summarizeUsage(session)

  let projections
  let meter
  try {
    projections = seams?.getProjections?.()
  } catch {
    projections = undefined
  }
  try {
    meter = seams?.getMeter?.()
  } catch {
    meter = undefined
  }

  const projection = readTokenUsageProjection(projections, session)
  const authoritative = projection.available ? totalsFromBuckets(projection.state?.totals) : null
  const totals = authoritative ?? walk.totals
  const byKindTotal =
    walk.byKind.answer.totals.totalTokens + walk.byKind.tool.totals.totalTokens + walk.byKind.mixed.totals.totalTokens

  return {
    ok: true,
    available: true,
    sessionId,
    spent: {
      // Which seam produced the number. `projection` is the Host's own replay
      // fold (retry-safe); `log-sum` means the Host lacks that unit and this is
      // a straight sum of the same provider-reported samples.
      source: authoritative === null ? 'log-sum' : 'projection',
      projection: projection.available ? { available: true, last: projection.state?.last ?? null } : projection,
      totals,
      calls: walk.calls,
      withUsage: walk.withUsage,
      withoutUsage: walk.withoutUsage,
      last: walk.last,
      byKind: walk.byKind,
      // The by-action split is grouped from the log; when a re-settled or
      // replayed step makes it disagree with the authoritative total the UI
      // must not print it as if it partitioned that total.
      splitReconciles: byKindTotal === totals.totalTokens,
    },
    pressure: readPressure(meter, session),
  }
}
