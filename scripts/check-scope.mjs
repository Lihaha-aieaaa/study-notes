#!/usr/bin/env node
/**
 * 组件作用域守卫（精确版）：查**指定 state 只出现在指定组件里**。
 *
 * 为什么不做全局扫描：client.js 里 `state`/`text`/`mode`/`error` 这类名字在几十个
 * 函数里出现，按名字全局找会满屏误报（第一版就是这么废掉的）。所以这里只钉
 * 「已经出过事、或结构上最容易放错」的几对 state↔组件，逐行核对它们是否都落在
 * 该组件的源码范围内。新增组件时把新 state 加进 PAIRS 即可。
 *
 * 真实事故（2026-11-08，三条都是单测抓不到的运行时崩）：
 *  · viewMode 声明在 NotesTab，却被贴进图谱的 RegionPanel →
 *    真机 `dsh-better-sidebar: viewMode is not defined`，图谱整页打不开
 *  · openRoot 同上（笔记列表手风琴）
 *  · detailView 同上（笔记详情页）
 *
 * 用法：node scripts/check-scope.mjs [file]
 * 退出码 0 = 都在位；1 = 越界，点名 file:line
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const target = process.argv[2] ?? path.join(here, '..', 'client.js')
const lines = fs.readFileSync(target, 'utf8').split('\n')

/** 只钉这几对：state 名 → 它必须待在的那个顶层组件。 */
const PAIRS = [
  ['pdfSelectionBar', 'PdfViewer'],
  ['pdfPinch', 'PdfViewer'],
  ['pdfZooming', 'PdfViewer'],
  ['pdfRasterScale', 'PdfViewer'],
  ['pdfZoomAnchor', 'PdfViewer'],
  ['pdfModePosition', 'PdfViewer'],
  ['pdfRetry', 'PdfViewer'],
  ['pptxTextView', 'ReaderTab'],
  ['searchMarkRef', 'PdfPage'],
  ['pptxSearchRoot', 'PptxPage'],
  ['pptxSearchOverlay', 'PptxPage'],
  ['materialQuery', 'MaterialSearch'],
  ['materialResult', 'MaterialSearch'],
  ['materialRequest', 'MaterialSearch'],
  ['searchNavigation', 'ReaderTab'],
  ['viewMode', 'NotesTab'],
  ['openRoot', 'NotesTab'],
  ['detailView', 'NotesTab'],
  ['recentIds', 'NotesTab'],
  ['graphDragRef', 'GraphTab'],
  ['GRAPH_CLICK_SLOP', 'GraphTab'],
]

const components = []
for (let index = 0; index < lines.length; index += 1) {
  const match = /^ {4}function ([A-Za-z_$][\w$]*)\(/.exec(lines[index])
  if (match !== null) components.push({ name: match[1], start: index })
}
components.forEach((entry, index) => {
  entry.end = index + 1 < components.length ? components[index + 1].start - 1 : lines.length - 1
})
const rangeOf = (name) => components.find((entry) => entry.name === name) ?? null

const problems = []
for (const [state, owner] of PAIRS) {
  const ownerRange = rangeOf(owner)
  if (ownerRange === null) {
    problems.push({ state, line: 0, where: '（找不到组件）', owner, text: `组件 ${owner} 不存在` })
    continue
  }
  const pattern = new RegExp(`(?<![\\w.$])${state.replace(/[$]/g, '\\$&')}(?![\\w$])`)
  for (let index = 0; index < lines.length; index += 1) {
    if (index >= ownerRange.start && index <= ownerRange.end) continue
    if (!pattern.test(lines[index])) continue
    if (/^\s*(\/\/|\*|\/\*)/.test(lines[index])) continue
    const holder = components.find((entry) => index >= entry.start && index <= entry.end)
    problems.push({
      state,
      line: index + 1,
      where: holder === null ? '（组件外）' : holder.name,
      owner,
      text: lines[index].trim().slice(0, 90),
    })
  }
  // 没声明也算问题（改名后表没跟上）。
  if (!lines.slice(ownerRange.start, ownerRange.end + 1).some((line) => line.includes(state))) {
    problems.push({ state, line: ownerRange.start + 1, where: owner, owner, text: `${owner} 里找不到 ${state}` })
  }
}

if (problems.length === 0) {
  console.log(`作用域检查通过：${PAIRS.length} 对 state↔组件都在位（${lines.length} 行）。`)
  process.exit(0)
}
console.error(`作用域检查失败：${problems.length} 处越界——`)
for (const item of problems) {
  console.error(`  client.js:${item.line}  ${item.state} 属于 ${item.owner}，却出现在 ${item.where}`)
  console.error(`    ${item.text}`)
}
process.exit(1)
