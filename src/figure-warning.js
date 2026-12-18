/**
 * One wording for the figure-numbering regression alarm, and the patterns that
 * make a stale claim detectable.
 *
 * ## Why this module exists (t32)
 *
 * The sentence "摄取层图编号按页重编，同名覆盖" was "fixed" twice (t12, t28) and
 * still turned up in audits. The reason was not a duplicate inside the pipeline
 * tool: the runtime claim there was rewritten both times, while **three other
 * files** described the same failure mode in their own words —
 *
 *   - `src/figures.js` (the `figures.collision` audit message),
 *   - `README.md` §7.9 (the historical note and the regression signal).
 *
 * So the fix is not another rewrite: the regression sentence lives here once, the
 * places that show it call `FIGURE_REGRESSION_SENTENCE()`, and
 * `test/figure-wording-guard.test.js` fails the build if a stale *claim* (a line
 * that uses the old phrasing without framing it as a regression) reappears under
 * `src/` or `scripts/`.
 *
 * ## Stale claim vs regression mention
 *
 * The old wording is not forbidden as such — a regression alarm has to name the
 * failure mode. What is forbidden is stating it as the current behaviour. So a
 * line is a violation when it contains one of `STALE_FIGURE_PATTERNS` **and** none
 * of `REGRESSION_MARKERS` ("回归告警", "退化", "修前", "曾经", "本应是").
 *
 * @module study-notes/figure-warning
 */

/** Head of the one and only regression alarm. */
export const FIGURE_REGRESSION_HEAD = '图编号回归告警'

/**
 * The canonical alarm sentence.
 *
 * Deliberately free of the old phrasing: the alarm says the counter *regressed*,
 * it never restates the old behaviour as if it were current.
 *
 * @param {string} [summary] What was measured, e.g. "74 张图只有 5 个不同文件".
 * @returns {string}
 */
export function FIGURE_REGRESSION_SENTENCE(summary) {
  const head = typeof summary === 'string' && summary.trim() !== ''
    ? `${FIGURE_REGRESSION_HEAD}：${summary.trim()}。`
    : `${FIGURE_REGRESSION_HEAD}。`
  return head
    + '本应是一个编号对应一张图（fig-001 起由 materializeFigures() 的全书计数器递增分配）；'
    + '出现本条即说明该计数器退化了，两个编号落到同一个文件，显示的图可能不是那一页的图。'
    + '请核对 materializeFigures() 的全书计数器是否还在。'
}

/**
 * Phrasings that only make sense as a *description of the old defect*.
 *
 * Keep this list short and concrete: every entry is something a future edit could
 * plausibly reintroduce when writing "what the ingest layer does".
 */
export const STALE_FIGURE_PATTERNS = Object.freeze([
  { name: '按页重编', pattern: /按页重编/ },
  { name: '按页重新编号', pattern: /按页重新编号/ },
  { name: '每页从 fig-001 起编', pattern: /每页从\s*fig-001/ },
  { name: 'per-page numbering', pattern: /per-page\s+numbering/i },
])

/** Markers that turn a mention into a regression statement instead of a claim. */
export const REGRESSION_MARKERS = Object.freeze([
  '回归告警',
  '退化',
  '修前',
  '曾经',
  '回归信号',
  '本应是',
])

/**
 * Classify one line of text.
 *
 * @param {string} line
 * @returns {{ patterns: string[], regressionFramed: boolean }}
 */
export function classifyFigureWording(line) {
  const text = String(line ?? '')
  const patterns = STALE_FIGURE_PATTERNS.filter((entry) => entry.pattern.test(text)).map((entry) => entry.name)
  const regressionFramed = REGRESSION_MARKERS.some((marker) => text.includes(marker))
  return { patterns, regressionFramed }
}

/**
 * Every stale *claim* in a text: old phrasing, no regression framing.
 *
 * @param {string} text
 * @param {{ file?: string, startLine?: number }} [where]
 * @returns {{ file: string, line: number, text: string, patterns: string[] }[]}
 */
export function findStaleClaims(text, where = {}) {
  const violations = []
  const lines = String(text ?? '').split('\n')
  for (const [offset, line] of lines.entries()) {
    const { patterns, regressionFramed } = classifyFigureWording(line)
    if (patterns.length === 0 || regressionFramed) continue
    violations.push({
      file: where.file ?? '<text>',
      line: (where.startLine ?? 1) + offset,
      text: line.trim(),
      patterns,
    })
  }
  return violations
}

/**
 * Every mention of the old phrasing, framed as a regression or not — used to
 * show the audit trail instead of hiding surviving mentions.
 *
 * @param {string} text
 * @param {{ file?: string, startLine?: number }} [where]
 * @returns {{ file: string, line: number, text: string, patterns: string[], regressionFramed: boolean }[]}
 */
export function findMentions(text, where = {}) {
  const mentions = []
  const lines = String(text ?? '').split('\n')
  for (const [offset, line] of lines.entries()) {
    const { patterns, regressionFramed } = classifyFigureWording(line)
    if (patterns.length === 0) continue
    mentions.push({
      file: where.file ?? '<text>',
      line: (where.startLine ?? 1) + offset,
      text: line.trim(),
      patterns,
      regressionFramed,
    })
  }
  return mentions
}
