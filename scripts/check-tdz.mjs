#!/usr/bin/env node
/**
 * 守卫：hook 依赖数组里"先用后声明"（TDZ 白屏的机械成因）。
 *
 * 2026-11-08 同一天撞了两次，都在 client.js：
 *   - Cannot access 'nodes' before initialization
 *   - Cannot access 'showNoteBody' before initialization
 * 两次都是「useCallback 的依赖数组里写了某个名字，而它的 const 声明在这行之后」。
 * 单测抓不到：测试跑的是函数与文案，不渲染浏览器界面。
 *
 * 用法：node scripts/check-tdz.mjs [文件...]（默认 plugins/study-notes/client.js）
 * 命中即 exit 1 并点名 file:line；干净 exit 0。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 该标识符在本文件里的声明位置（const/let/var/function/class），找不到返回 -1。 */
function declarationIndex(source, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // 指针落在关键字上（不是它前面的空白/换行），否则行号会少算一行。
  const re = new RegExp(`\\b(?:const|let|var|function|class)\\s+${escaped}\\b`)
  const hit = re.exec(source)
  return hit === null ? -1 : hit.index
}

function lineOf(source, index) {
  return source.slice(0, index).split('\n').length
}

export function scan(source) {
  const problems = []
  // hook 的依赖数组：`}, [a, b])` 这种收尾形状；同一文件里大量出现，足够用。
  // 两种真实形状都要覆盖：`}, [deps])` 与 `},\n  [deps],\n)` —— 后者尾巴有逗号，
  // 第一版正则漏了它，导致真实反例（showNoteBody 白屏）扫不出来（2026-11-08 自证）。
  const depsPattern = /}\s*,\s*\[([^\]]*)\]\s*,?\s*\)/g
  let match
  while ((match = depsPattern.exec(source)) !== null) {
    const listStart = match.index + match[0].indexOf('[')
    for (const raw of match[1].split(',')) {
      const name = raw.trim()
      // 只看裸标识符；`props.ctx`、字符串、空位跳过。
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue
      const declaredAt = declarationIndex(source, name)
      if (declaredAt === -1) continue
      if (declaredAt > listStart) {
        problems.push({
          name,
          line: lineOf(source, listStart),
          declaredLine: lineOf(source, declaredAt),
        })
      }
    }
  }
  return problems
}

const isMain = process.argv[1] !== undefined && import.meta.url.endsWith(path.basename(process.argv[1]))
if (isMain) {
  const targets = process.argv.slice(2)
  const files = targets.length > 0 ? targets : ['client.js']
  let bad = 0
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8')
    for (const problem of scan(source)) {
      bad += 1
      console.error(`${file}:${problem.line} 依赖里用了 ${problem.name}，但它的声明在第 ${problem.declaredLine} 行`)
    }
  }
  if (bad > 0) {
    console.error(`\n${bad} 处「先用后声明」——运行到这里会 Cannot access before initialization（白屏）。`)
    process.exit(1)
  }
  console.log(`TDZ 检查通过（${files.length} 个文件）`)
}
