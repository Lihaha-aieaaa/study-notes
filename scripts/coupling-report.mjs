#!/usr/bin/env node
/**
 * Regenerate the machine section of `COUPLING.md` from the real import graph.
 *
 * Run it after any change to `src/`, `index.js` or `client.js`:
 *
 * ```bash
 * node plugins/study-notes/scripts/coupling-report.mjs            # rewrite in place
 * node plugins/study-notes/scripts/coupling-report.mjs --check    # read-only: 0 when current, 1 when stale
 * ```
 *
 * It is idempotent: running it twice produces byte-identical machine sections
 * (the section is regenerated from the graph, never appended to). The manual
 * section is hand-written and only read, never rewritten.
 *
 * The analysis lives in `scripts/coupling-graph.mjs` so `test/coupling.test.js`
 * judges exactly the same graph this script prints.
 *
 * ## Writing is atomic (t114)
 *
 * `COUPLING.md` was once found at **0 bytes** — 307 lines gone. The write used
 * `fs.writeFileSync(target, …)`, which opens the target with `'w'`: the first
 * thing that happens is the truncation, and the bytes only land afterwards. If
 * the process dies in between (a killed test worker, an aborted run), the file
 * is left empty and every manual entry is lost.
 *
 * So the file is now written the same way a careful editor saves: build the
 * whole text in memory → write it to a temp file **next to** the target →
 * `rename` it over the target. `rename` inside one directory is atomic, so a
 * reader sees either the old file or the new one, never a half-written one; a
 * failure before the rename leaves the target exactly as it was, and the temp
 * file is removed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  MANUAL_BEGIN,
  MANUAL_END,
  audit,
  buildGraph,
  machineBlock,
  parseManualTable,
  MACHINE_BEGIN,
  MACHINE_END,
} from './coupling-graph.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')
// `COUPLING_DOC` lets the guard test exercise the writer against a temp copy
// instead of rewriting the repository's document.
const DOC = process.env.COUPLING_DOC
  ? path.resolve(process.env.COUPLING_DOC)
  : path.join(PLUGIN_ROOT, 'COUPLING.md')

/**
 * The document template used when `COUPLING.md` does not exist yet.
 *
 * @param {string} machine
 * @returns {string}
 */
function template(machine) {
  return `# 学习笔记插件 · 耦合登记表（t33）

> 规则见 \`docs/学习笔记插件-耦合登记规则-20261108.md\`：**耦合可以存在，但必须被登记**；
> 没登记的向上/同层依赖，\`test/coupling.test.js\` 直接红；循环依赖一律红。
>
> 本文件两段：**机器段**由 \`scripts/coupling-report.mjs\` 生成（不手改），
> **人工段**只写"为什么"和"什么时候能删"，不抄清单。

## 机器段（脚本生成）

<!-- coupling:machine:begin（由 scripts/coupling-report.mjs 生成，请勿手改）-->
<!-- coupling:machine:end -->

## 人工段（手写：只有同层依赖与向上例外需要登记）

${MANUAL_BEGIN}

| 从 | 到 | 类型 | 为什么（具体到"不看这条会踩什么坑"） | 什么条件下可以删掉 |
|---|---|---|---|---|
${MANUAL_END}
`
}

/**
 * Replace the machine section (or append it when the file has none).
 *
 * @param {string} markdown
 * @param {string} machine
 * @returns {string}
 */
function withMachine(markdown, machine) {
  const start = markdown.indexOf(MACHINE_BEGIN)
  const end = markdown.indexOf(MACHINE_END)
  if (start >= 0 && end > start) {
    return markdown.slice(0, start) + machine + markdown.slice(end + MACHINE_END.length)
  }
  return `${markdown.trimEnd()}\n\n## 机器段（脚本生成）\n\n${machine}\n`
}

/**
 * @param {string} markdown
 * @returns {string}
 */
function manualSkeleton(markdown) {
  if (markdown.includes(MANUAL_BEGIN) && markdown.includes(MANUAL_END)) return markdown
  return `${markdown.trimEnd()}\n\n## 人工段（手写：只有同层依赖与向上例外需要登记）\n\n${MANUAL_BEGIN}\n\n| 从 | 到 | 类型 | 为什么（具体到"不看这条会踩什么坑"） | 什么条件下可以删掉 |\n|---|---|---|---|---|\n${MANUAL_END}\n`
}

/**
 * Write `content` to `target` **atomically**: temp file in the same directory,
 * then `rename`. Never opens `target` for writing, so no failure can truncate it.
 *
 * @param {string} target
 * @param {string} content
 * @param {{ beforeRename?: () => void }} [hooks] Test seam: throwing here proves
 *   the target survives a failure at the last moment before the swap.
 * @returns {{ bytes: number }}
 */
export function commitReport(target, content, hooks = {}) {
  if (typeof content !== 'string' || content === '') {
    // An empty report is never a legitimate state; refuse instead of writing
    // zero bytes (that is exactly the damage this function exists to prevent).
    throw new Error('refusing to write an empty report')
  }
  const dir = path.dirname(target)
  const temp = path.join(dir, `.${path.basename(target)}.${process.pid}.tmp`)
  try {
    fs.writeFileSync(temp, content)
    if (typeof hooks.beforeRename === 'function') hooks.beforeRename()
    fs.renameSync(temp, target)
    return { bytes: Buffer.byteLength(content, 'utf8') }
  } catch (error) {
    // Leave the target untouched; sweep the temp file so a failed run does not
    // drip `.tmp` files into a tracked directory.
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp)
    } catch {
      // The temp file is best-effort cleanup; the target is what matters.
    }
    throw error
  }
}

function main() {
  const checkOnly = process.argv.includes('--check')
  const graph = buildGraph(PLUGIN_ROOT)

  if (graph.dangling.length > 0) {
    console.error('相对 import 指向了不存在的模块（先修代码，再生成登记表）：')
    for (const entry of graph.dangling) console.error(`  ${entry.from} → ${entry.specifier}`)
    process.exit(1)
  }

  // The hand-written section lives **in this file** and nowhere else. If the file
  // is gone (deleted by hand, or truncated by some other tool), generating a fresh
  // one would quietly produce an empty manual table — and the very next `--check`
  // would call that "consistent". Refuse, and say how to get the rows back.
  if (!fs.existsSync(DOC)) {
    console.error('COUPLING.md 不存在：人工段（手写登记）只在这份文件里，凭空生成会把它变成空表，而 --check 还会说「一致」。')
    console.error('先从 git 恢复，再跑本脚本：git checkout -- plugins/study-notes/COUPLING.md')
    process.exit(2)
  }
  const existing = fs.readFileSync(DOC, 'utf8')
  const manual = parseManualTable(existing)
  const report = audit(graph, manual)
  const machine = machineBlock(graph, {
    sameLayer: report.sameLayer.length,
    upward: report.upward.length,
    cycles: report.cycles.length,
  })
  const next = withMachine(manualSkeleton(existing), machine)

  console.log(`模块 ${graph.modules.length} · 依赖边 ${graph.edges.length} · 同层 ${report.sameLayer.length} · 向上 ${report.upward.length} · 环 ${report.cycles.length}`)
  if (report.unregisteredSameLayer.length > 0) {
    console.log(`未登记的同层依赖 ${report.unregisteredSameLayer.length} 条（人工段补登）：`)
    for (const edge of report.unregisteredSameLayer) console.log(`  ${edge.from} → ${edge.to}`)
  }
  if (report.unregisteredUpward.length > 0) {
    console.log(`未登记的向上依赖 ${report.unregisteredUpward.length} 条（必须登记为「向上例外」）：`)
    for (const edge of report.unregisteredUpward) console.log(`  ${edge.from} → ${edge.to}`)
  }
  for (const cycle of report.cycles) console.log(`循环依赖：${cycle.join(' → ')}`)

  if (checkOnly) {
    const current = existing === next
    console.log(current ? 'COUPLING.md 与当前 import 图一致' : 'COUPLING.md 已过期，请重跑本脚本')
    process.exit(current ? 0 : 1)
  }
  if (existing !== next) {
    commitReport(DOC, next)
    console.log(`已写入 ${path.relative(PLUGIN_ROOT, DOC)}`)
  } else {
    console.log('无需改动（逐字节相同）')
  }
}

/**
 * Are we the entry point? Compares **real** paths: on macOS `os.tmpdir()` hands
 * out `/var/...` while Node resolves modules under `/private/var/...`, so a plain
 * `import.meta.url === pathToFileURL(argv[1])` comparison silently returns false
 * and the script would exit 0 having done nothing.
 *
 * @returns {boolean}
 */
function isEntryPoint() {
  if (process.argv[1] === undefined) return false
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

// Importable for the probe (`scripts/probe-coupling-atomic.mjs`) without
// running the generator as a side effect.
if (isEntryPoint()) main()
