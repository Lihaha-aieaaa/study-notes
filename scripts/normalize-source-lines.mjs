#!/usr/bin/env node
/**
 * 把笔记正文里的「来源：PHYS30151-week02 P.10 第 3 段」改写成可点的
 * 「来源：[[P.10]] 第 3 段 · PHYS30151-week02」。
 *
 * 为什么：来源写成纯文本就点不动，而 `[[P.x]]` 才是笔记里的双链写法
 * （2026-11-09 用户：「来源还是 [[P.10]] 第 3 段 书 7c9f2ae5 而不是在笔记里」）。
 *
 * 用法：
 *   node scripts/normalize-source-lines.mjs           # 只预览（默认）
 *   node scripts/normalize-source-lines.mjs --apply    # 真写库（先自动备份）
 *
 * 只改「来源：」开头那一行；其余内容一字不动。改写走 updateNote，会照常留修订记录。
 */
import fs from 'node:fs'
import path from 'node:path'

import { openDatabase } from '../src/db.js'
import { updateNote } from '../src/notes.js'

const apply = process.argv.includes('--apply')
const dataDir = process.env.DSH_STUDY_NOTES_DATA ?? path.join(process.env.HOME ?? '', '.dsh', 'study-notes')
const dbPath = path.join(dataDir, 'study-notes.db')
if (!fs.existsSync(dbPath)) {
  console.error(`找不到数据库：${dbPath}`)
  process.exit(1)
}

/** 「PHYS30151-week02 P.10 第 3 段」→ { material: 'PHYS30151-week02', page: 10, para: 3 } */
function parseSourceLine(line) {
  const match = /^(\s*来源[:：]\s*)(.*)$/.exec(line)
  if (match === null) return null
  const rest = match[2]
  if (rest.includes('[[')) return null // 已经是链接，跳过
  const page = /(?:^|\s)P\.?\s*(\d{1,4})/.exec(rest)
  if (page === null) return null
  const para = /第\s*(\d+)\s*段/.exec(rest)
  const material = rest.replace(/P\.?\s*\d{1,4}.*$/, '').trim()
  const parts = [`[[P.${Number(page[1])}]]`]
  if (para !== null) parts.push(`第 ${Number(para[1])} 段`)
  if (material !== '') parts.push(material)
  return `${match[1]}${parts.join(' · ')}`
}

const db = openDatabase(dbPath, { readonly: !apply })
const rows = db.prepare('SELECT id, title, body FROM notes').all()
const changes = []
for (const row of rows) {
  const lines = String(row.body ?? '').split('\n')
  let touched = false
  const next = lines.map((line) => {
    const replaced = parseSourceLine(line)
    if (replaced === null) return line
    touched = true
    return replaced
  })
  if (touched) changes.push({ id: row.id, title: row.title, before: row.body, after: next.join('\n') })
}

if (changes.length === 0) {
  console.log('没有需要改写的来源行（已经是 [[P.x]] 或没有来源行）。')
  db.close()
  process.exit(0)
}

for (const item of changes) {
  const before = item.before.split('\n').find((line) => /^\s*来源[:：]/.test(line)) ?? ''
  const after = item.after.split('\n').find((line) => /^\s*来源[:：]/.test(line)) ?? ''
  console.log(`\n《${item.title}》`)
  console.log(`  - ${before}`)
  console.log(`  + ${after}`)
}

if (!apply) {
  console.log(`\n预览模式：${changes.length} 张笔记会被改写。加 --apply 才写库。`)
  db.close()
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const backup = path.join(dataDir, `study-notes.db.bak-${stamp}`)
fs.copyFileSync(dbPath, backup)
console.log(`\n已备份：${backup}`)
for (const item of changes) {
  updateNote(db, item.id, { body: item.after }, { actor: 'user', now: new Date().toISOString() })
}
console.log(`已改写 ${changes.length} 张笔记的来源行。`)
db.close()
