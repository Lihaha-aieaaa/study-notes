#!/usr/bin/env node
/**
 * Verify the token readout against the **real** Host services.
 *
 * `node --test` proves the plugin's own logic against stubs that mirror the
 * Host contract. This script goes one step further and mounts the actual
 * packages from the installed Harness (inside `app.asar`) into a real Cordis
 * `Context`:
 *
 *   - `@deepseek-ai/dsh-session-projection` → `ctx.sessionProjections`
 *   - `@deepseek-ai/dsh-token-meter`        → `ctx.tokenMeter` (which registers
 *                                             the `tokenUsage` projection)
 *   - `@deepseek-ai/dsh-session`            → real `Session`s with real
 *                                             turn/step/assistant sequences
 *
 * It proves four things, and they are the four that matter:
 *
 *   1. the plugin really can reach the number from a live Host, through
 *      `ctx.sessionProjections.stateOf(session, 'tokenUsage')`;
 *   2. the number it prints equals the Host's own total;
 *   3. a **re-settled** step is counted once (the fold replaces it), where a
 *      hand-rolled event sum would count it twice — "不估算" also means "不重复";
 *   4. `ctx.tokenMeter.measure()` answers on the same session, so the
 *      context-pressure line is real too (its baseline kind is printed).
 *
 * It also records the case that goes the other way: after `llm/retry-started`
 * the retried attempt **is** added, because it really ran. Both numbers are
 * written into the record so nobody has to guess the rule later.
 *
 * It needs the Harness app on disk, so it is a script and not part of
 * `node --test`:
 *
 * ```bash
 * ELECTRON_RUN_AS_NODE=1 \
 *   "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
 *   plugins/study-notes/scripts/verify-usage.mjs
 * ```
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

import { usageReport } from '../src/usage.js'

/** Where the Harness keeps its packages (overridable for another install). */
const HOST_ROOT = process.env.DSH_ASAR_DIR ?? '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh'

/** Resolve a Host package from the app bundle. */
function requireHost(name) {
  return createRequire(path.join(HOST_ROOT, 'package.json'))(name)
}

/**
 * Mount the two real Host services on one real Context.
 *
 * @param {{ Context: any, SessionProjectionRegistry: any, TokenMeter: any }} host
 */
function mountHost(host) {
  const ctx = new host.Context()
  new host.SessionProjectionRegistry(ctx)
  new host.TokenMeter(ctx, {})
  const model = { kind: 'model', provider: 'deepseek-official', model: 'deepseek-flash' }

  /** Append one assistant settlement the way the agent loop does. */
  const settle = (session, turn, step, usage, blocks = [{ type: 'text', text: 'ok' }]) => {
    session.append(
      'assistant/message',
      {
        turn,
        step,
        message: { id: `m-${turn}-${step}-${session.seq}`, content: blocks, source: model },
        stream: [],
        usage,
      },
      { surfaceOp: 'append' },
    )
  }

  return { ctx, settle }
}

/** The Host's own total, computed from its projection buckets. */
function hostTotal(ctx, session) {
  const state = ctx.sessionProjections.stateOf(session, 'tokenUsage')
  return {
    state,
    total:
      state.totals.uncachedInputTokens +
      state.totals.cacheReadTokens +
      state.totals.cacheWriteTokens +
      state.totals.outputTokens,
  }
}

/** What a hand-rolled sum over the log would have said. */
function naiveTotal(session) {
  return session
    .ownEvents()
    .filter((event) => event.type === 'assistant/message' && event.data.usage !== undefined)
    .reduce((sum, event) => sum + (event.data.usage.totalTokens ?? 0), 0)
}

function main() {
  if (!fs.existsSync(path.join(HOST_ROOT, 'package.json'))) {
    console.error(`Host packages not found at ${HOST_ROOT}\nSet DSH_ASAR_DIR to <app.asar>/dsh and re-run.`)
    process.exit(2)
  }
  const host = {
    Context: requireHost('@deepseek-ai/cordis').Context,
    SessionProjectionRegistry: requireHost('@deepseek-ai/dsh-session-projection').SessionProjectionRegistry,
    TokenMeter: requireHost('@deepseek-ai/dsh-token-meter').TokenMeter,
    Session: requireHost('@deepseek-ai/dsh-session').Session,
  }

  /* ── scenario A: the one the readout must get right ─────────────── */
  const a = mountHost(host)
  const sessionA = host.Session.create('sess-usage-probe')
  sessionA.append('request/header', {
    header: { config: { provider: 'deepseek-official', model: 'deepseek-flash' } },
    reason: 'initial',
  })
  sessionA.append('turn/start', { turn: 1 })
  sessionA.append('step/start', { turn: 1, step: 1 })
  sessionA.append(
    'user/message',
    { id: 'u-1', content: [{ type: 'text', text: '读第 42 页' }], source: { kind: 'user' } },
    { surfaceOp: 'append' },
  )
  a.settle(sessionA, 1, 1, { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 })
  sessionA.append('step/end', { turn: 1, step: 1 })
  sessionA.append('step/start', { turn: 1, step: 2 })
  a.settle(sessionA, 1, 2, { inputTokens: 2000, outputTokens: 300, totalTokens: 2300 }, [
    { type: 'tool-call', id: 'c-1', name: 'study_note_create', arguments: '{}' },
  ])
  // The same step settles a second time with a different sample: a replay or a
  // re-settlement inside the step. The Host replaces; a sum would add.
  a.settle(sessionA, 1, 2, { inputTokens: 2100, outputTokens: 310, totalTokens: 2410 }, [
    { type: 'tool-call', id: 'c-1', name: 'study_note_create', arguments: '{}' },
  ])
  sessionA.append('step/end', { turn: 1, step: 2 })
  sessionA.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  /* ── scenario B: a genuine retry does cost twice ────────────────── */
  const b = mountHost(host)
  const sessionB = host.Session.create('sess-usage-retry')
  sessionB.append('turn/start', { turn: 1 })
  sessionB.append('step/start', { turn: 1, step: 1 })
  b.settle(sessionB, 1, 1, { inputTokens: 500, outputTokens: 50, totalTokens: 550 })
  sessionB.append('llm/retry-started', { turn: 1, step: 1 })
  b.settle(sessionB, 1, 1, { inputTokens: 500, outputTokens: 50, totalTokens: 550 })
  sessionB.append('step/end', { turn: 1, step: 1 })
  sessionB.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const hostA = hostTotal(a.ctx, sessionA)
  const naiveA = naiveTotal(sessionA)
  const hostB = hostTotal(b.ctx, sessionB)
  const naiveB = naiveTotal(sessionB)

  const report = usageReport(
    {
      getAgent: (id) => (id === sessionA.id ? { session: sessionA } : undefined),
      getProjections: () => a.ctx.get('sessionProjections'),
      getMeter: () => a.ctx.get('tokenMeter'),
    },
    sessionA.id,
  )

  const rows = [
    ['A events appended', sessionA.ownEvents().length],
    ['A host projection buckets', JSON.stringify(hostA.state.totals)],
    ['A host tokenUsage total', hostA.total],
    ['A plugin report source', report.spent?.source],
    ['A plugin report total', report.spent?.totals.totalTokens],
    ['A naive event sum (over-counts)', naiveA],
    ['A split reconciles', String(report.spent?.splitReconciles)],
    [
      'A tokenMeter pressure',
      report.pressure?.available
        ? `${report.pressure.totalTokens} (baseline ${report.pressure.baselineKind})`
        : `拿不到 (${report.pressure?.reason}: ${report.pressure?.detail ?? ''})`,
    ],
    ['B host total (retry billed twice)', hostB.total],
    ['B naive sum', naiveB],
  ]
  for (const [label, value] of rows) console.log(`${label.padEnd(34)} ${value}`)

  const failures = []
  if (report.spent?.source !== 'projection') failures.push(`expected the projection seam, got ${report.spent?.source}`)
  if (report.spent?.totals.totalTokens !== hostA.total) {
    failures.push(`plugin total ${report.spent?.totals.totalTokens} != host total ${hostA.total}`)
  }
  if (!(naiveA > hostA.total)) failures.push('the re-settled step was not replaced — the probe proves nothing')
  if (report.spent?.splitReconciles !== false) failures.push('the split should not claim to reconcile after a re-settlement')
  if (report.pressure?.available !== true) failures.push(`tokenMeter did not answer: ${report.pressure?.reason}`)
  if (hostB.total !== naiveB) failures.push('a genuine retry should be billed twice (measured rule changed?)')

  fs.writeFileSync(
    path.join(import.meta.dirname, 'usage-probe-record.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        node: process.versions.node,
        replacement: { host: hostA.total, naive: naiveA, state: hostA.state, report },
        retry: { host: hostB.total, naive: naiveB },
      },
      null,
      2,
    ),
  )

  if (failures.length > 0) {
    console.error('\nFAILED:')
    for (const failure of failures) console.error(`  - ${failure}`)
    process.exit(1)
  }
  console.log('\nOK: spend and pressure both read from the Host; a re-settled step counts once, a real retry counts twice.')
}

main()
