#!/usr/bin/env node
/**
 * 探测：`COUPLING.md` 会不会在失败路径上被**截断成 0 字节**（t114）。
 *
 * 2026-11-08 18:29 真的发生了一次：307 行全没了，文件是 0 字节。原因是
 * `fs.writeFileSync(target, …)` 的第一步就是 `open(target, 'w')`——**先截断，再写**。
 * 中间只要进程死掉（测试 worker 被杀、跑一半中断），文件就永久空着。
 *
 * 这个脚本做三件事，全部当场打印 sha256 与字节数：
 *
 * 1. **反例**：用旧写法的**最小模型**（`openSync(target,'w')` 之后中断）证明
 *    「先截断」这条路真的会把文件清空——否则这个探测本身就是假守卫。
 * 2. **修复后**：调真实导出 `commitReport()`，在 rename 前一刻抛错 → 目标文件
 *    必须**逐字节不变**；成功路径 → 内容更新到新字节数。
 * 3. **删除后的行为**：`commitReport()` 本身能把文件重建；但**生成器拒绝**在目标
 *    缺失时凭空生成——人工段（41 条手写登记）只存在那份文件里，凭空生成会得到
 *    空表，而 `--check` 随后还会说「一致」（假的绿）。这一条用真脚本验一次。
 *
 * 全程在**临时目录**里跑，不碰仓库里的 `COUPLING.md`；脚本结尾打印结论行。
 *
 * ```bash
 * node plugins/study-notes/scripts/probe-coupling-atomic.mjs
 * ```
 */
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { commitReport } from './coupling-report.mjs'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, '..')
const REAL_DOC = path.join(PLUGIN_ROOT, 'COUPLING.md')

/** @param {string} file @returns {{ sha: string, bytes: number }} */
function fingerprint(file) {
  if (!fs.existsSync(file)) return { sha: '(missing)', bytes: 0 }
  const buffer = fs.readFileSync(file)
  return { sha: crypto.createHash('sha256').update(buffer).digest('hex'), bytes: buffer.length }
}

/** @param {string} label @param {{ sha: string, bytes: number }} value */
function line(label, value) {
  return `${label.padEnd(34)} sha256=${value.sha.slice(0, 16)}… bytes=${value.bytes}`
}

const ORIGINAL = [
  '# COUPLING 报告',
  '',
  '| 从 | 到 | 类型 | 为什么 | 什么条件下可以删掉 |',
  '|---|---|---|---|---|',
  '| `src/a.js` | `src/b.js` | 同层 | 例子 | 永不需要 |',
  '',
  '<!-- coupling:machine:begin（由 scripts/coupling-report.mjs 生成，请勿手改）-->',
  '模块 1 · 依赖边 1 · 同层 1 · 向上 0 · 环 0',
  '<!-- coupling:machine:end -->',
  '',
].join('\n')

const realBefore = fingerprint(REAL_DOC)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coupling-atomic-'))
const target = path.join(dir, 'COUPLING.md')
const report = []

try {
  fs.writeFileSync(target, ORIGINAL)
  const before = fingerprint(target)
  report.push(line('① 原始 COUPLING.md', before))
  report.push(`   ${before.bytes} 字节 / ${ORIGINAL.split('\n').length - 1} 行`)

  // ── 1. 反例：旧写法的失败窗口 ───────────────────────────────────────
  // `fs.writeFileSync` 等价于 open('w') + write + close。这里只做第一步，然后
  // 模拟进程死掉——这正是 18:29 那次剩下的现场。
  const failed = fs.openSync(target, 'w')
  fs.closeSync(failed) // 死掉前只留下了「截断」这一步
  const afterModel = fingerprint(target)
  report.push(line('② 旧写法模型中断后', afterModel))
  const modelTruncated = afterModel.bytes === 0
  report.push(`   旧写法会变空：${modelTruncated ? '是（0 字节）' : '否'}`)
  if (!modelTruncated) report.push('   ⚠️ 反例没变空，说明这个探测本身失效——先修探测')

  // 还原，进入真实实现。
  fs.writeFileSync(target, ORIGINAL)

  // ── 2. 修复后：rename 前失败 → 目标必须不动 ─────────────────────────
  const beforeReal = fingerprint(target)
  let threw = false
  try {
    commitReport(target, `${ORIGINAL}\n追加一行。\n`, {
      beforeRename() {
        throw new Error('注入的失败：rename 之前中断')
      },
    })
  } catch {
    threw = true
  }
  const afterFailure = fingerprint(target)
  report.push(line('③ 原子写 + rename 前抛错', afterFailure))
  report.push(`   抛错=${threw} 目标未变=${afterFailure.sha === beforeReal.sha && afterFailure.bytes === beforeReal.bytes}`)
  const survivedFailure = threw && afterFailure.sha === beforeReal.sha

  // 临时文件不许留在目录里。
  const leftovers = fs.readdirSync(dir).filter((name) => name.includes('.tmp'))
  report.push(`   残留 .tmp 文件：${leftovers.length === 0 ? '0 个' : leftovers.join(', ')}`)

  // ── 3. 成功路径 ────────────────────────────────────────────────────
  const nextContent = `${ORIGINAL}\n追加一行。\n`
  commitReport(target, nextContent)
  const afterSuccess = fingerprint(target)
  report.push(line('④ 原子写成功', afterSuccess))
  report.push(`   字节数符合预期=${afterSuccess.bytes === Buffer.byteLength(nextContent, 'utf8')}`)
  const updated = afterSuccess.sha !== beforeReal.sha

  // ── 4. 删除后：原子写能重建；但真生成器必须**拒绝**（人工段在文件里）──
  fs.unlinkSync(target)
  commitReport(target, ORIGINAL)
  const rebuilt = fingerprint(target)
  report.push(line('⑤ commitReport 删除后重建', rebuilt))
  report.push(`   重建内容与原文一致=${rebuilt.sha === before.sha}`)

  // 把生成器搬到一个**没有 COUPLING.md** 的临时 plugin 根里跑：它必须拒绝，
  // 而不是凭空生成一份没有人工段的空表（那样 --check 会说「一致」，是假绿）。
  const sandbox = path.join(dir, 'plugin', 'scripts')
  fs.mkdirSync(sandbox, { recursive: true })
  for (const name of ['coupling-report.mjs', 'coupling-graph.mjs']) {
    fs.copyFileSync(path.join(SCRIPT_DIR, name), path.join(sandbox, name))
  }
  const guard = spawnSync(process.execPath, [path.join(sandbox, 'coupling-report.mjs')], {
    cwd: path.resolve(sandbox, '..'),
    encoding: 'utf8',
  })
  const sandboxDoc = path.join(path.resolve(sandbox, '..'), 'COUPLING.md')
  const generatorRefused = guard.status !== 0 && !fs.existsSync(sandboxDoc)
  report.push(`⑦ 无 COUPLING.md 时生成器拒绝=${generatorRefused}（exit=${guard.status}，未建文件=${!fs.existsSync(sandboxDoc)}）`)
  if (!generatorRefused) {
    report.push(`   子进程 stdout：${(guard.stdout ?? '').trim().split('\n').slice(0, 2).join(' / ') || '(空)'}`)
    report.push(`   子进程 stderr：${(guard.stderr ?? '').trim().split('\n').slice(0, 2).join(' / ') || '(空)'}`)
  }
  report.push(`   仓库里的 COUPLING.md 未受影响=${fingerprint(REAL_DOC).sha === realBefore.sha}`)

  // 空内容必须被拒绝（不写 0 字节）。
  let emptyRejected = false
  try {
    commitReport(target, '')
  } catch {
    emptyRejected = true
  }
  const afterEmpty = fingerprint(target)
  report.push(`⑥ 空内容被拒绝=${emptyRejected} 目标未变=${afterEmpty.sha === rebuilt.sha}`)

  const ok = modelTruncated && survivedFailure && updated && rebuilt.sha === before.sha
    && emptyRejected && generatorRefused
  console.log(report.join('\n'))
  console.log(ok ? '\n结论：原子写生效——失败不截断、成功才替换、删了能重建。' : '\n结论：失败，见上面的读数。')
  process.exit(ok ? 0 : 1)
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
