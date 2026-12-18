/**
 * Coupling guard (t33): the four judgments from
 * `docs/学习笔记插件-耦合登记规则-20261108.md`, enforced against the real
 * import graph.
 *
 * | 情况 | 判定 |
 * |---|---|
 * | 向下（高层 → 低层） | 允许，机器段自动登记 |
 * | 同层互相依赖 | 允许，但必须写进 `COUPLING.md` 的人工段 |
 * | 向上依赖（低层 → 高层） | 禁止，除非登记为「向上例外」 |
 * | 循环依赖 | 一律禁止 |
 * | 机器段与真实图不一致 | 红（多一条 / 少一条都算） |
 *
 * The analysis is `scripts/coupling-graph.mjs` — the same module
 * `scripts/coupling-report.mjs` uses to *write* the document, so the document and
 * the check cannot disagree about what the graph is.
 *
 * ## Why the tests also build synthetic graphs
 *
 * A guard that only ever sees a healthy repository is a guard nobody has seen
 * work. The last three tests inject an upward edge, a cycle and a drifted machine
 * section into an in-memory graph and assert each one is caught — the same code
 * path the real assertions use.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  LAYERS,
  MANUAL_BEGIN,
  MANUAL_END,
  MACHINE_BEGIN,
  MACHINE_END,
  assignLayer,
  audit,
  buildGraph,
  findCycles,
  machineBlock,
  matchesPattern,
  parseMachineBlock,
  parseManualTable,
} from '../scripts/coupling-graph.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.join(HERE, '..')
const DOC_PATH = path.join(PLUGIN_ROOT, 'COUPLING.md')

/** The document, read once per test run. */
function readDoc() {
  assert.ok(fs.existsSync(DOC_PATH), 'COUPLING.md 不存在：先跑 node scripts/coupling-report.mjs')
  return fs.readFileSync(DOC_PATH, 'utf8')
}

/** Plugin graph + registered manual rows. */
function load() {
  const doc = readDoc()
  const graph = buildGraph(PLUGIN_ROOT)
  const manual = parseManualTable(doc)
  return { doc, graph, manual, report: audit(graph, manual) }
}

/** @param {{ from: string, to: string }}[] */
function formatEdges(edges) {
  return edges.map((edge) => `${edge.from} → ${edge.to}`).join('\n  ')
}

test('① every upward import is registered as an explicit exception', () => {
  const { report } = load()
  assert.deepEqual(
    report.unregisteredUpward,
    [],
    `这些向上依赖（低层 import 高层）没有登记在 COUPLING.md 人工段：\n  ${formatEdges(report.unregisteredUpward)}`,
  )
})

test('② every same-layer import is registered', () => {
  const { report } = load()
  assert.deepEqual(
    report.unregisteredSameLayer,
    [],
    `这些同层依赖没有登记在 COUPLING.md 人工段：\n  ${formatEdges(report.unregisteredSameLayer)}`,
  )
})

test('③ no cycles, ever', () => {
  const { report } = load()
  assert.deepEqual(
    report.cycles,
    [],
    `发现循环依赖（规则：一律禁止，写理由也不行）：\n${report.cycles.map((cycle) => `  ${cycle.join(' → ')}`).join('\n')}`,
  )
})

test('④ the machine section is exactly what the current graph produces', () => {
  const { doc, graph, report } = load()
  const expected = machineBlock(graph, {
    sameLayer: report.sameLayer.length,
    upward: report.upward.length,
    cycles: report.cycles.length,
  })
  const start = doc.indexOf(MACHINE_BEGIN)
  const end = doc.indexOf(MACHINE_END)
  assert.ok(start >= 0 && end > start, 'COUPLING.md 缺少机器段标记')
  const actual = doc.slice(start, end + MACHINE_END.length)
  assert.equal(
    actual,
    expected,
    '机器段与实际 import 图不一致（多一条或少一条都算）：重跑 node scripts/coupling-report.mjs',
  )

  // Belt and braces: the parsed edge list must equal the graph's, both ways.
  const claimed = parseMachineBlock(doc).map((edge) => `${edge.from}→${edge.to}→${edge.direction}`).sort()
  const real = graph.edges.map((edge) => `${edge.from}→${edge.to}→${edge.direction}`).sort()
  assert.deepEqual(claimed, real)
})

test('the manual table stays honest: no stale rows, no empty reasons', () => {
  const { report } = load()
  assert.deepEqual(
    report.staleRows.map((row) => `${row.from} → ${row.to} (${row.type})`),
    [],
    '这些人工段条目已经不对应任何真实依赖了（删掉，或它描述的是另一条边）',
  )
  assert.deepEqual(
    report.vagueRows.map((row) => `${row.from} → ${row.to}: ${row.why}`),
    [],
    '这些条目的「为什么」太含糊（少于 12 字或就是「为了复用」）：写明不看这条会踩什么坑',
  )
})

test('every module is assigned a layer, and an unknown path is an error, not a default', () => {
  const graph = buildGraph(PLUGIN_ROOT)
  for (const module of graph.modules) {
    assert.ok(LAYERS[module.layer], `${module.path} 的层级无效：${module.layer}`)
    assert.ok(module.why.length > 0, `${module.path} 归层没有说明理由`)
  }
  // A brand-new file must be filed explicitly; assuming a layer is how an
  // unregistered upward import would sneak in.
  assert.throws(() => assignLayer('src/brand-new-module.js'), /属于哪一层/)
  assert.throws(() => assignLayer('web/reader-script.js'), /属于哪一层/)
})

test('the report script is idempotent and --check is read-only', () => {
  // Run the writer against a copy: a test must not mutate the repository's
  // document (the guard is here to detect drift, not to fix it silently).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-coupling-'))
  const copy = path.join(dir, 'COUPLING.md')
  try {
    const before = fs.readFileSync(DOC_PATH, 'utf8')
    fs.writeFileSync(copy, before)
    const env = { ...process.env, COUPLING_DOC: copy }
    const script = path.join(PLUGIN_ROOT, 'scripts', 'coupling-report.mjs')
    execFileSync(process.execPath, [script], { cwd: PLUGIN_ROOT, env })
    const once = fs.readFileSync(copy, 'utf8')
    execFileSync(process.execPath, [script], { cwd: PLUGIN_ROOT, env })
    const twice = fs.readFileSync(copy, 'utf8')
    assert.equal(once, twice, '连跑两次产物不一致：脚本不幂等')
    assert.equal(before, once, '文档本来就是当前的：重跑不应改动（除非机器段过期）')
    // --check must not write.
    execFileSync(process.execPath, [script, '--check'], { cwd: PLUGIN_ROOT, env })
    assert.equal(fs.readFileSync(copy, 'utf8'), twice)
    // The repository's own document was never touched by this test.
    assert.equal(fs.readFileSync(DOC_PATH, 'utf8'), before)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('the analyzer catches an unregistered upward edge (injected graph)', () => {
  const synthetic = {
    modules: [
      { path: 'a/low.js', layer: 1, layerName: LAYERS[1], why: 'synthetic' },
      { path: 'a/high.js', layer: 4, layerName: LAYERS[4], why: 'synthetic' },
    ],
    edges: [{ from: 'a/low.js', to: 'a/high.js', fromLayer: 1, toLayer: 4, direction: 'up' }],
    dangling: [],
  }
  const report = audit(synthetic, [])
  assert.equal(report.unregisteredUpward.length, 1)
  assert.equal(report.unregisteredUpward[0].from, 'a/low.js')

  // ...and a registered exception makes it acceptable.
  const registered = audit(synthetic, [{
    from: 'a/low.js',
    to: 'a/high.js',
    type: '向上例外',
    why: '合成用例：低层需要高层常量',
    removal: '把常量搬下去就删',
    line: 1,
  }])
  assert.equal(registered.unregisteredUpward.length, 0)
})

test('the analyzer catches a cycle, including a self-import (injected graph)', () => {
  const edges = [
    { from: 'a/x.js', to: 'a/y.js' },
    { from: 'a/y.js', to: 'a/x.js' },
    { from: 'a/z.js', to: 'a/z.js' },
  ]
  const cycles = findCycles(edges, ['a/x.js', 'a/y.js', 'a/z.js'])
  assert.deepEqual(cycles, [['a/x.js', 'a/y.js'], ['a/z.js']])
  // A straight line is not a cycle.
  assert.deepEqual(findCycles([{ from: 'a/x.js', to: 'a/y.js' }], ['a/x.js', 'a/y.js']), [])
})

test('the machine-section check catches a drifted document (injected text)', () => {
  const graph = { modules: [{ path: 'a/x.js', layer: 1, layerName: LAYERS[1], why: 'synthetic' }], edges: [], dangling: [] }
  const good = machineBlock(graph, { sameLayer: 0, upward: 0, cycles: 0 })
  const withExtraEdge = good.replace(
    '|---|---|---|---|',
    '|---|---|---|---|\n| a/x.js | a/ghost.js | L1 数据 → L1 数据 | same |',
  )
  const parsedGood = parseMachineBlock(`<!-- x -->\n${good}\n<!-- y -->`)
  const parsedExtra = parseMachineBlock(`<!-- x -->\n${withExtraEdge}\n<!-- y -->`)
  assert.equal(parsedGood.length, 0)
  assert.equal(parsedExtra.length, 1, '多出来的边必须能被解析出来，否则第④条判定是空转')
})

test('glob patterns used by the manual table behave', () => {
  assert.ok(matchesPattern('src/tools/*.js', 'src/tools/define.js'))
  assert.ok(!matchesPattern('src/tools/*.js', 'src/tools/sub/define.js'))
  assert.ok(matchesPattern('src/ingest/**', 'src/ingest/pdf/lexer.js'))
  assert.ok(matchesPattern('src/*-route.js', 'src/note-route.js'))
  assert.ok(!matchesPattern('src/*-route.js', 'src/reader.js'))
})

/** Markers are exported for the script; assert the document actually has them. */
test('the document has both sections and the manual table is not empty', () => {
  const doc = readDoc()
  for (const marker of [MACHINE_BEGIN, MACHINE_END, MANUAL_BEGIN, MANUAL_END]) {
    assert.ok(doc.includes(marker), `COUPLING.md 缺少标记：${marker}`)
  }
  const rows = parseManualTable(doc)
  const { report } = load()
  // One row may cover several edges (patterns), so compare coverage rather than
  // row count: every same-layer and upward edge must be covered by some row.
  assert.equal(report.unregisteredSameLayer.length, 0)
  assert.equal(report.unregisteredUpward.length, 0)
  assert.ok(rows.length >= 10, `人工段只有 ${rows.length} 条，明显没登记全`)
  for (const row of rows) {
    assert.ok(row.why.length >= 12, `${row.from} → ${row.to} 的「为什么」太短`)
    assert.ok(row.removal.length >= 6, `${row.from} → ${row.to} 的「什么条件下可以删掉」太短`)
  }
})
