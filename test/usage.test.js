/**
 * Token usage: the numbers must be the Host's, and "can't tell" must be a
 * state the UI can render — not a zero.
 *
 * Two seams are exercised here with fakes, because the real ones need a live
 * Host process:
 *   - the session log (`assistant/message` carries the provider's `usage`),
 *   - `ctx.tokenMeter.measure()` (context pressure, a different number).
 *
 * The point of most of these cases is what happens when a seam is missing:
 * `spent` survives, `pressure` reports exactly which half is absent, and an
 * unknown session says so instead of printing 0.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  TOKEN_USAGE_PROJECTION,
  USAGE_PATH,
  addUsage,
  classifyStep,
  emptyTotals,
  readPressure,
  readTokenUsageProjection,
  sessionEvents,
  summarizeUsage,
  totalsFromBuckets,
  usageReport,
} from '../src/usage.js'
import { createUsageHandler } from '../src/usage-route.js'

/* ── fixtures ──────────────────────────────────────────────────────── */

/**
 * One `assistant/message` event shape, trimmed to what the summarizer reads.
 *
 * @param {{ usage?: object, blocks?: { type: string }[] }} [input]
 */
function assistantEvent({ usage, blocks = [{ type: 'text' }] } = {}) {
  return {
    type: 'assistant/message',
    seq: 1,
    time: 0,
    data: { turn: 1, step: 1, message: { id: 'm', content: blocks, source: { kind: 'model' } }, stream: [], ...(usage ? { usage } : {}) },
  }
}

/** A session stub: `ownEvents` is preferred, `snapshotEvents` is the fallback. */
function fakeSession(id, events, { own = true } = {}) {
  return own
    ? { id, ownEvents: () => events, snapshotEvents: () => events }
    : { id, snapshotEvents: () => events }
}

/** Minimal request/response pair. */
function exchange(url, method = 'GET') {
  const chunks = []
  const res = {
    statusCode: 0,
    headers: {},
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = headers ?? {}
      return this
    },
    end(body) {
      if (body !== undefined) chunks.push(String(body))
      this.body = chunks.join('')
    },
  }
  return { req: { method, url }, res }
}

/** The JSON body of a finished fake response. */
function body(res) {
  return JSON.parse(res.body)
}

/* ── the sum is the provider's, not ours ───────────────────────────── */

test('spend is the sum of the provider-reported usage in the log', () => {
  const session = fakeSession('s-1', [
    { type: 'user/message', data: {} },
    assistantEvent({ usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 } }),
    { type: 'tool/call', data: {} },
    assistantEvent({ usage: { inputTokens: 1500, outputTokens: 300, cacheReadTokens: 900 } }),
    { type: 'turn/end', data: {} },
  ])
  const spent = summarizeUsage(session)
  assert.equal(spent.calls, 2)
  assert.equal(spent.withUsage, 2)
  assert.equal(spent.withoutUsage, 0)
  // 1200 + (1500 + 300) — the second call reported no totalTokens, so the
  // documented fallback applies.
  assert.equal(spent.totals.totalTokens, 3000)
  assert.equal(spent.totals.inputTokens, 2500)
  assert.equal(spent.totals.outputTokens, 500)
  assert.equal(spent.totals.cacheReadTokens, 900)
})

test('cache counters are reported but never added into the total again', () => {
  // Providers already include cached input in inputTokens; adding cacheRead a
  // second time would inflate the bill the user reads.
  const totals = emptyTotals()
  addUsage(totals, { inputTokens: 100, outputTokens: 20, cacheReadTokens: 80, totalTokens: 120 })
  assert.equal(totals.totalTokens, 120)
  assert.equal(totals.cacheReadTokens, 80)
})

test('a call with no reported usage is counted, not invented', () => {
  const session = fakeSession('s-2', [
    assistantEvent({ usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } }),
    assistantEvent({ blocks: [{ type: 'text' }] }), // interrupted: no usage
  ])
  const spent = summarizeUsage(session)
  assert.equal(spent.calls, 2)
  assert.equal(spent.withUsage, 1)
  assert.equal(spent.withoutUsage, 1)
  assert.equal(spent.totals.totalTokens, 15)
})

test('an empty session is zero, and says how many calls it saw', () => {
  const spent = summarizeUsage(fakeSession('s-3', []))
  assert.equal(spent.calls, 0)
  assert.equal(spent.totals.totalTokens, 0)
  assert.equal(spent.last, null)
  assert.equal(spent.events, 0)
})

test('the by-action split uses the same provider numbers, only grouped', () => {
  const session = fakeSession('s-4', [
    assistantEvent({ usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 }, blocks: [{ type: 'text' }] }),
    assistantEvent({ usage: { inputTokens: 200, outputTokens: 20, totalTokens: 220 }, blocks: [{ type: 'tool-call' }] }),
    assistantEvent({ usage: { inputTokens: 300, outputTokens: 30, totalTokens: 330 }, blocks: [{ type: 'text' }, { type: 'tool-call' }] }),
  ])
  const spent = summarizeUsage(session)
  assert.equal(spent.byKind.answer.calls, 1)
  assert.equal(spent.byKind.answer.totals.totalTokens, 110)
  assert.equal(spent.byKind.tool.calls, 1)
  assert.equal(spent.byKind.tool.totals.totalTokens, 220)
  assert.equal(spent.byKind.mixed.calls, 1)
  assert.equal(spent.byKind.mixed.totals.totalTokens, 330)
  // The split must partition the total exactly — no double counting.
  const summed = spent.byKind.answer.totals.totalTokens + spent.byKind.tool.totals.totalTokens + spent.byKind.mixed.totals.totalTokens
  assert.equal(summed, spent.totals.totalTokens)
})

test('classifyStep reads the blocks it is given, and tolerates junk', () => {
  assert.equal(classifyStep([{ type: 'text' }]), 'answer')
  assert.equal(classifyStep([{ type: 'reasoning' }]), 'answer')
  assert.equal(classifyStep([{ type: 'tool-call' }]), 'tool')
  assert.equal(classifyStep([{ type: 'text' }, { type: 'tool-call' }]), 'mixed')
  assert.equal(classifyStep([]), 'answer')
  assert.equal(classifyStep(undefined), 'answer')
  assert.equal(classifyStep([null, 42, { type: 'tool-call' }]), 'tool')
})

test('a fork counts its own events, not the inherited prefix', () => {
  const own = [{ ...assistantEvent({ usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } }), inherited: false }]
  const session = {
    id: 'fork',
    ownEvents: () => own,
    snapshotEvents: () => [
      assistantEvent({ usage: { inputTokens: 999, outputTokens: 999, totalTokens: 1998 } }),
      ...own,
    ],
  }
  assert.deepEqual(sessionEvents(session), own)
  assert.equal(summarizeUsage(session).totals.totalTokens, 10)
})

test('a session without ownEvents falls back to its snapshot', () => {
  const session = fakeSession('s-5', [assistantEvent({ usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })], { own: false })
  assert.equal(summarizeUsage(session).totals.totalTokens, 2)
})

/* ── pressure is a different number, and may be absent ─────────────── */

test('pressure is read from tokenMeter when the Host has one', () => {
  const meter = {
    measure: (session) => ({
      logRevision: 42,
      baseline: { kind: 'usage', tokens: 9000, usage: { inputTokens: 9000, outputTokens: 0 } },
      surfaceDeltaTokens: 200,
      totalTokens: 9200,
      surfaceTokens: 9200,
      nodes: [],
    }),
  }
  const pressure = readPressure(meter, fakeSession('s-6', []))
  assert.equal(pressure.available, true)
  assert.equal(pressure.totalTokens, 9200)
  assert.equal(pressure.baselineKind, 'usage')
  assert.equal(pressure.surfaceDeltaTokens, 200)
  assert.equal(pressure.logRevision, 42)
})

test('a Host without tokenMeter says so instead of guessing', () => {
  const pressure = readPressure(undefined, fakeSession('s-7', []))
  assert.deepEqual(pressure, { available: false, reason: 'no-token-meter' })
})

test('a throwing measure is a reported state, not an exception', () => {
  const meter = {
    measure() {
      throw new Error('surface unavailable')
    },
  }
  const pressure = readPressure(meter, fakeSession('s-8', []))
  assert.equal(pressure.available, false)
  assert.equal(pressure.reason, 'measure-failed')
  assert.match(pressure.detail, /surface unavailable/)
})

/* ── the report: real numbers, or an explicit "can't tell" ─────────── */

test('an unknown session reports 拿不到, never a zero', () => {
  const report = usageReport({ getAgent: () => undefined, getMeter: () => undefined }, 'not-here')
  assert.equal(report.ok, false)
  assert.equal(report.available, false)
  assert.equal(report.code, 'unknown-session')
  assert.match(report.message, /拿不到/)
  assert.equal(report.spent, undefined, 'no fabricated empty totals')
})

test('a missing session id reports 拿不到', () => {
  const report = usageReport({ getAgent: () => undefined }, undefined)
  assert.equal(report.ok, false)
  assert.equal(report.code, 'missing-session')
  assert.match(report.message, /拿不到/)
})

test('spend survives even when the Host has no tokenMeter', () => {
  const agent = { session: fakeSession('s-9', [assistantEvent({ usage: { inputTokens: 40, outputTokens: 2, totalTokens: 42 } })]) }
  const report = usageReport({ getAgent: () => agent, getMeter: () => undefined }, 's-9')
  assert.equal(report.ok, true)
  assert.equal(report.sessionId, 's-9')
  assert.equal(report.spent.totals.totalTokens, 42)
  assert.deepEqual(report.pressure, { available: false, reason: 'no-token-meter' })
})

test('a throwing agent lookup is reported, not propagated', () => {
  const report = usageReport({ getAgent: () => { throw new Error('registry closed') } }, 's-10')
  assert.equal(report.ok, false)
  assert.equal(report.code, 'unknown-session')
})

/* ── the endpoint ──────────────────────────────────────────────────── */

test('the usage path is the one the reader page calls', () => {
  assert.equal(USAGE_PATH, '/study-notes/usage')
})

test('GET /study-notes/usage?session=… answers with the report', () => {
  const agent = { session: fakeSession('s-11', [assistantEvent({ usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 } })]) }
  const handler = createUsageHandler({ getAgent: (id) => (id === 's-11' ? agent : undefined), getMeter: () => undefined })
  const { req, res } = exchange('/study-notes/usage?session=s-11')
  handler(req, res)
  assert.equal(res.statusCode, 200)
  assert.match(res.headers['content-type'], /application\/json/)
  const payload = body(res)
  assert.equal(payload.ok, true)
  assert.equal(payload.spent.totals.totalTokens, 10)
})

test('a request without a session is a 400 the UI can explain', () => {
  const handler = createUsageHandler({ getAgent: () => undefined, getMeter: () => undefined })
  const { req, res } = exchange('/study-notes/usage')
  handler(req, res)
  assert.equal(res.statusCode, 400)
  assert.equal(body(res).code, 'missing-session')
})

test('a session this Host process does not hold is a 404', () => {
  const handler = createUsageHandler({ getAgent: () => undefined, getMeter: () => undefined })
  const { req, res } = exchange('/study-notes/usage?session=elsewhere')
  handler(req, res)
  assert.equal(res.statusCode, 404)
  assert.equal(body(res).code, 'unknown-session')
})

test('the endpoint refuses methods that are not GET/HEAD', () => {
  const handler = createUsageHandler({ getAgent: () => undefined, getMeter: () => undefined })
  const { req, res } = exchange('/study-notes/usage?session=x', 'POST')
  handler(req, res)
  assert.equal(res.statusCode, 405)
  assert.equal(res.headers.allow, 'GET, HEAD')
})

test('no usage is written to disk or cached between requests', () => {
  // The endpoint is a live read of the Host's own state: two calls with a log
  // that grew in between must differ. A cache here would show a stale number.
  const events = [assistantEvent({ usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })]
  const agent = { session: fakeSession('s-12', events) }
  const handler = createUsageHandler({ getAgent: () => agent, getMeter: () => undefined })

  const first = exchange('/study-notes/usage?session=s-12')
  handler(first.req, first.res)
  assert.equal(body(first.res).spent.totals.totalTokens, 2)

  events.push(assistantEvent({ usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 } }))
  const second = exchange('/study-notes/usage?session=s-12')
  handler(second.req, second.res)
  assert.equal(body(second.res).spent.totals.totalTokens, 9)
})

/* ── the authoritative fold: the Host's own tokenUsage projection ───── */

/** A `ctx.sessionProjections` stub answering one key. */
function fakeProjections(state, { key = TOKEN_USAGE_PROJECTION } = {}) {
  const calls = []
  return {
    calls,
    stateOf(session, requested) {
      calls.push(requested)
      return requested === key ? state : undefined
    },
  }
}

test('the projection key is the one the Host registers', () => {
  // `@deepseek-ai/dsh-token-meter/lib/index.js:393-395`
  assert.equal(TOKEN_USAGE_PROJECTION, 'tokenUsage')
})

test('the durable buckets map to a total without double counting', () => {
  const totals = totalsFromBuckets({
    uncachedInputTokens: 1000,
    outputTokens: 200,
    cacheReadTokens: 3000,
    cacheWriteTokens: 400,
  })
  assert.equal(totals.inputTokens, 4400) // 1000 uncached + 3000 read + 400 write
  assert.equal(totals.totalTokens, 4600)
  // Junk and negatives are treated as absent, never as a negative bill.
  assert.equal(totalsFromBuckets({ uncachedInputTokens: -5, outputTokens: Number.NaN }).totalTokens, 0)
  assert.equal(totalsFromBuckets(undefined).totalTokens, 0)
})

test('spend comes from the projection when the Host has it', () => {
  const agent = { session: fakeSession('s-20', [assistantEvent({ usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } })]) }
  const projections = fakeProjections({
    totals: { uncachedInputTokens: 9000, outputTokens: 800, cacheReadTokens: 200, cacheWriteTokens: 0 },
    last: { turn: 3, step: 2, buckets: { uncachedInputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } },
  })
  const report = usageReport({ getAgent: () => agent, getProjections: () => projections, getMeter: () => undefined }, 's-20')
  assert.equal(report.spent.source, 'projection')
  assert.equal(report.spent.totals.totalTokens, 10000) // 9000 + 800 + 200 + 0
  assert.equal(report.spent.projection.available, true)
  assert.equal(report.spent.projection.last.turn, 3)
  assert.deepEqual(projections.calls, ['tokenUsage'])
})

test('a re-settled step makes the by-action split disagree — and says so', () => {
  // Two settlements for the same step: the log walk adds both, the Host's fold
  // replaces the first (measured in scripts/verify-usage.mjs). The split must
  // therefore not claim to partition the authoritative total.
  const session = fakeSession('s-21', [
    assistantEvent({ usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } }),
    assistantEvent({ usage: { inputTokens: 100, outputTokens: 10, totalTokens: 110 } }),
  ])
  const agent = { session }
  const projections = fakeProjections({
    totals: { uncachedInputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
    last: null,
  })
  const report = usageReport({ getAgent: () => agent, getProjections: () => projections }, 's-21')
  assert.equal(report.spent.totals.totalTokens, 110, 'the authoritative number, not the walk')
  assert.equal(report.spent.splitReconciles, false, 'the split must not be printed as if it partitioned this')
})

test('a Host without the projection falls back to the labelled log sum', () => {
  const agent = { session: fakeSession('s-22', [assistantEvent({ usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } })]) }
  const report = usageReport({ getAgent: () => agent, getProjections: () => ({ stateOf: () => undefined }) }, 's-22')
  assert.equal(report.spent.source, 'log-sum')
  assert.equal(report.spent.totals.totalTokens, 10)
  assert.equal(report.spent.projection.available, false)
  assert.equal(report.spent.projection.reason, 'no-tokenUsage-projection')
  assert.equal(report.spent.splitReconciles, true)
})

test('a throwing projection is a reported state, not an exception', () => {
  const agent = { session: fakeSession('s-23', [assistantEvent({ usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } })]) }
  const projections = {
    stateOf() {
      throw new Error('unit not materialised')
    },
  }
  const report = usageReport({ getAgent: () => agent, getProjections: () => projections }, 's-23')
  assert.equal(report.spent.source, 'log-sum')
  assert.equal(report.spent.projection.reason, 'projection-failed')
  assert.match(report.spent.projection.detail, /not materialised/)
})

test('a Host with no sessionProjections service is reported as such', () => {
  assert.deepEqual(readTokenUsageProjection(undefined, fakeSession('s-24', [])), {
    available: false,
    reason: 'no-session-projections',
  })
})

test('the endpoint forwards the projection seam', () => {
  const agent = { session: fakeSession('s-25', []) }
  const projections = fakeProjections({
    totals: { uncachedInputTokens: 500, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
    last: null,
  })
  const handler = createUsageHandler({ getAgent: () => agent, getProjections: () => projections })
  const { req, res } = exchange('/study-notes/usage?session=s-25')
  handler(req, res)
  assert.equal(res.statusCode, 200)
  const payload = body(res)
  assert.equal(payload.spent.source, 'projection')
  assert.equal(payload.spent.totals.totalTokens, 550)
})
