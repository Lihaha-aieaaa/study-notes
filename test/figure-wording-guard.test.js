/**
 * Guard: the stale "figure numbers are re-numbered per page" claim must not
 * come back, and the regression alarm must keep one wording.
 *
 * ## What this guard covers
 *
 * | path | rule |
 * |---|---|
 * | `src/tools/**`, `scripts/**` | **zero** mention of the old phrasing, framed or not (these are the files this task owns) |
 * | `src/**` (other), `README.md`, `test/**` | a mention is allowed only when the same line frames it as a regression ("回归告警/退化/修前/曾经/本应是"), otherwise it is a stale claim |
 * | `src/figure-warning.js` | exempt: it *defines* the patterns (that is its job) |
 * | `src/figures.js` | listed as pending: the audit message still lives there in the owner's file (out of this task's write scope) — the guard fails if that pending entry goes stale, so it must be removed when the file is fixed |
 *
 * It deliberately does **not** scan `web/`, `client.js`, `evidence/`, `docs/` or
 * anything outside `plugins/study-notes/`.
 *
 * ## Why a guard test and not another rewrite
 *
 * t12 and t28 both edited the runtime claim in `src/tools/pipeline-run.js`; the
 * phrase survived in three *other* files describing the same failure mode, and a
 * line-number audit attributed those hits back to the tool. This test makes the
 * distinction explicit: a claim (stale wording, no regression framing) fails the
 * build; a regression mention (same wording, framed as historical) is allowed and
 * is printed so the audit trail stays visible.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createPipelineRunTool } from '../src/tools/pipeline-run.js'
import {
  FIGURE_REGRESSION_HEAD,
  FIGURE_REGRESSION_SENTENCE,
  STALE_FIGURE_PATTERNS,
  classifyFigureWording,
  findMentions,
  findStaleClaims,
} from '../src/figure-warning.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(HERE, '..')

/** Owned paths: the old phrasing may not appear here at all. */
const STRICT_DIRS = ['src/tools', 'scripts']

/**
 * Files allowed to contain the patterns as literals:
 * the module that *defines* them, and this test (its detector samples are the
 * probe strings — without them there is nothing to verify).
 */
const DEFINITION_FILES = ['src/figure-warning.js', 'test/figure-wording-guard.test.js']

/**
 * Files that still mention the old phrasing and are outside this task's write
 * scope. Each entry must still actually contain a mention, so the list cannot
 * silently outlive the problem.
 */
// Empty on purpose (t34): `src/figures.js` now calls `FIGURE_REGRESSION_SENTENCE()`
// instead of restating the failure mode, so it no longer needs an exemption. The
// "pending list cannot outlive the problem" test below turns red the moment an
// entry outlives its problem, so do not add one back without a live problem.
const PENDING = []

/**
 * Everything the guard reads: `[relativePath, text]`.
 *
 * @returns {{ path: string, text: string }[]}
 */
function corpus() {
  const files = []
  const walk = (relative) => {
    const absolute = path.join(ROOT, relative)
    if (!fs.existsSync(absolute)) return
    const stat = fs.statSync(absolute)
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(absolute).sort()) {
        if (entry === 'node_modules' || entry.startsWith('.')) continue
        walk(path.join(relative, entry))
      }
      return
    }
    if (!/\.(js|mjs|cjs|json|md|html|css|txt)$/.test(relative)) return
    files.push({ path: relative.split(path.sep).join('/'), text: fs.readFileSync(absolute, 'utf8') })
  }
  for (const dir of ['src', 'scripts', 'test']) walk(dir)
  for (const file of ['README.md', 'package.json']) walk(file)
  return files
}

test('the owned paths never mention the old phrasing (src/tools, scripts)', () => {
  const violations = []
  for (const entry of corpus()) {
    if (!STRICT_DIRS.some((dir) => entry.path.startsWith(`${dir}/`))) continue
    if (DEFINITION_FILES.includes(entry.path)) continue
    const mentions = findMentions(entry.text, { file: entry.path })
    for (const mention of mentions) {
      violations.push(`${mention.file}:${mention.line} [${mention.patterns.join(', ')}] ${mention.text}`)
    }
  }
  assert.deepEqual(violations, [], `stale figure-numbering phrasing is not allowed in src/tools or scripts:\n${violations.join('\n')}`)
})

test('elsewhere, the old phrasing survives only as a regression mention', () => {
  const violations = []
  const allowed = []
  for (const entry of corpus()) {
    if (STRICT_DIRS.some((dir) => entry.path.startsWith(`${dir}/`))) continue
    if (DEFINITION_FILES.includes(entry.path)) continue
    // `findStaleClaims` is exactly "old phrasing, no regression framing".
    for (const violation of findStaleClaims(entry.text, { file: entry.path })) {
      violations.push(`${violation.file}:${violation.line} [${violation.patterns.join(', ')}] ${violation.text}`)
    }
    for (const mention of findMentions(entry.text, { file: entry.path })) {
      if (mention.regressionFramed) allowed.push(`${mention.file}:${mention.line} ${mention.text}`)
    }
  }
  assert.deepEqual(violations, [], `these lines state the old behaviour as current:\n${violations.join('\n')}`)
  // Not an assertion on content — a visible audit trail in the test output.
  assert.ok(Array.isArray(allowed))
  if (process.env.STUDY_NOTES_SHOW_WORDING) {
    console.log(`regression mentions kept:\n${allowed.join('\n')}`)
  }
})

test('the pending list cannot outlive the problem it excuses', () => {
  for (const entry of PENDING) {
    const absolute = path.join(ROOT, entry.file)
    assert.ok(fs.existsSync(absolute), `${entry.file} is listed as pending but does not exist — remove the entry`)
    const mentions = findMentions(fs.readFileSync(absolute, 'utf8'), { file: entry.file })
    assert.ok(
      mentions.length > 0,
      `${entry.file} no longer mentions the old phrasing — remove it from PENDING so the strict rule applies`,
    )
  }
})

test('one wording: the pipeline alert is built from the shared constant', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'tools', 'pipeline-run.js'), 'utf8')
  assert.match(source, /FIGURE_REGRESSION_SENTENCE\(/, 'the alert must call the shared sentence builder')
  assert.doesNotMatch(
    source,
    /本应是一个编号对应一张图（fig-001 起由/,
    'the sentence itself must not be inlined again (that is how t12 and t28 drifted apart)',
  )

  // And the rendered text really carries it, through the tool's own renderer.
  const tool = createPipelineRunTool({ db: {}, paths: {}, selections: {}, now: () => '2026-11-08T12:00:00.000Z' })
  const renderText = (value) => tool.output.render({}, value).map((part) => part.text ?? '').join('\n')
  const rendered = renderText({
    estimateLine: '预计 2 张 note',
    material: { title: '物理 选择性必修第二册', pageCount: 2, unit: 'page' },
    notes: { created: 2, skipped: 0 },
    figures: { collision: true, extracted: 74, distinctLabels: 5 },
    graph: { edges: 0, sequence: 0, tags: [] },
  })
  assert.ok(rendered.includes(FIGURE_REGRESSION_HEAD), `alert head missing:\n${rendered}`)
  assert.ok(
    rendered.includes(FIGURE_REGRESSION_SENTENCE('74 张图只有 5 个不同文件')),
    `alert must be the canonical sentence:\n${rendered}`,
  )
  // No regression alarm when the invariant holds.
  const clean = renderText({
    estimateLine: '预计 2 张 note',
    material: { title: '物理', pageCount: 2, unit: 'page' },
    notes: { created: 2, skipped: 0 },
    figures: { collision: false, extracted: 74, distinctLabels: 74 },
    graph: { edges: 0, sequence: 0, tags: [] },
  })
  assert.ok(!clean.includes(FIGURE_REGRESSION_HEAD), 'the alarm must stay silent when figures are book-unique')
})

test('the detector itself: a claim fails, a regression mention passes', () => {
  // A stale claim — exactly what this guard exists to catch.
  assert.equal(findStaleClaims('摄取层图编号按页重编，同名覆盖。').length, 1)
  assert.equal(findStaleClaims('图编号按页重新编号，所以会撞车').length, 1)
  assert.equal(findStaleClaims('per-page numbering collides').length, 1)

  // A regression mention — same words, framed as history, allowed.
  assert.equal(findStaleClaims('回归告警：编号一旦退化成按页重编就会同名覆盖').length, 0)
  assert.equal(findStaleClaims('修前按页重编会同名覆盖，已修').length, 0)
  assert.equal(findStaleClaims('本应是全书唯一，不会每页从 fig-001 起编').length, 0)

  // The classifier is line-scoped: a framing word elsewhere does not excuse it.
  const twoLines = '编号按页重编，同名覆盖\n本应是全书唯一'
  assert.equal(findStaleClaims(twoLines).length, 1, 'framing must be on the same line as the claim')
  assert.deepEqual(STALE_FIGURE_PATTERNS.map((entry) => entry.name), ['按页重编', '按页重新编号', '每页从 fig-001 起编', 'per-page numbering'])
  assert.equal(classifyFigureWording('图编号回归告警').regressionFramed, true)
})
