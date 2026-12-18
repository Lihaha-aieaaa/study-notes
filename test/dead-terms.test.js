/**
 * t75：已删除词守卫——删掉的东西不许悄悄回来。
 *
 * 读 `test/dead-terms.mjs` 的词表，把插件源码 / 文档 / 测试都扫一遍：
 * 任何一个死词出现就红，并打印「文件:行号 + 那一行」。历史记录（决策记录、
 * 功能总表的入坟段、当时的证据脚本、反向断言）逐条白名单，每条都写原因。
 *
 * 设计上只做一件事，不写通用文本检查框架：一个扫描函数 + 一个断言。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { ALLOWED, DEAD_TERMS, SCAN_ROOTS, SELF_FILES, VERIFIED_STILL_LIVE } from './dead-terms.mjs'

const PLUGIN_ROOT = path.join(import.meta.dirname, '..')

/** 把 SCAN_ROOTS 展开成 [{ file(仓库相对 POSIX), text }]。 */
function collectFiles(root = PLUGIN_ROOT) {
  const files = []
  const push = (absolute, relative) => {
    let text = ''
    try {
      text = fs.readFileSync(absolute, 'utf8')
    } catch {
      return
    }
    files.push({ file: relative.split(path.sep).join('/'), text })
  }
  for (const entry of SCAN_ROOTS) {
    const base = path.resolve(root, entry.dir)
    if (entry.files !== undefined) {
      for (const name of entry.files) push(path.join(base, name), path.join(entry.dir, name))
      continue
    }
    if (!fs.existsSync(base)) continue
    const walk = (dir, relative) => {
      for (const name of fs.readdirSync(dir).sort()) {
        const absolute = path.join(dir, name)
        const stat = fs.statSync(absolute)
        if (stat.isDirectory()) {
          if (name === 'node_modules' || name === '.git' || name === 'evidence') continue
          walk(absolute, path.join(relative, name))
          continue
        }
        if (!entry.extensions.some((extension) => name.endsWith(extension))) continue
        // docs/ 用仓库相对路径报出来，别的用插件相对路径。
        const relPath = entry.prefix === undefined
          ? path.join(entry.dir, relative, name)
          : path.join(entry.prefix, path.relative(base, absolute))
        push(absolute, relPath)
      }
    }
    walk(base, '')
  }
  return files
}

/**
 * 扫一遍：返回每个命中（file / line / text / term），白名单命中单独归类。
 *
 * @param {{ file: string, text: string }[]} files
 * @param {{ term: string, file: string }[]} allowed
 * @returns {{ hits: { term: string, file: string, line: number, text: string }[], allowedHits: { term: string, file: string, line: number }[] }}
 */
export function scan(files, allowed = ALLOWED) {
  const allowedKeys = new Set(allowed.map((entry) => `${entry.file}\u0000${entry.term}`))
  const hits = []
  const allowedHits = []
  for (const source of files) {
    if (SELF_FILES.includes(source.file)) continue
    const lines = source.text.split('\n')
    for (const term of DEAD_TERMS) {
      for (const [index, line] of lines.entries()) {
        if (!line.includes(term.term)) continue
        const key = `${source.file}\u0000${term.term}`
        if (allowedKeys.has(key)) {
          allowedHits.push({ term: term.term, file: source.file, line: index + 1 })
        } else {
          hits.push({ term: term.term, file: source.file, line: index + 1, text: line.trim().slice(0, 120) })
        }
      }
    }
  }
  return { hits, allowedHits }
}

const format = (hit) => `${hit.file}:${hit.line}  ${hit.term}  ${hit.text}`

test('no removed term comes back anywhere in code, docs or tests', () => {
  const files = collectFiles()
  assert.ok(files.length > 50, `扫描面太小（${files.length} 个文件），守卫等于没开`)
  const { hits } = scan(files)
  assert.deepEqual(hits.map(format), [], '已删除的词又出现了（白名单里没有它）')
})

test('the retired note form field stays out of application code', () => {
  // Look for property reads, object fields and column definitions. HTML forms
  // and the migration that removes the old column are separate uses.
  const field = /\.form\b|['"]form['"]\s*\]|(?:\bform|['"]form['"])\s*\??\s*:|^\s*form\s+TEXT\b|\b(?:NOTE_FORMS|requireForm|formLabel)\b/
  const hits = []
  for (const { file, text } of collectFiles()) {
    if (!/^(?:src\/|web\/|scripts\/|index\.js$|client\.js$)/.test(file) ||
        /(?:^|\/)vendor\//.test(file) || !/\.m?js$/.test(file)) continue
    for (const [index, line] of text.split('\n').entries()) {
      if (!/^\s*(?:\*|\/\/)/.test(line) && field.test(line)) hits.push(`${file}:${index + 1} ${line.trim()}`)
    }
  }
  assert.deepEqual(hits, [])
})

test('the whitelist is honest: every entry still points at a real occurrence', () => {
  const files = collectFiles()
  const { allowedHits } = scan(files)
  const used = new Set(allowedHits.map((hit) => `${hit.file}\u0000${hit.term}`))
  const stale = ALLOWED
    .filter((entry) => !used.has(`${entry.file}\u0000${entry.term}`))
    .map((entry) => `${entry.file} × ${entry.term}（${entry.why}）`)
  assert.deepEqual(stale, [], '白名单条目已不再命中——它现在只是遮蔽，删掉这条')
  for (const entry of ALLOWED) assert.ok(entry.why.trim().length >= 8, `白名单必须写原因：${entry.file} × ${entry.term}`)
})

test('every dead term is described well enough to be actionable', () => {
  for (const term of DEAD_TERMS) {
    assert.equal(typeof term.term, 'string')
    assert.ok(term.term.length >= 4, `${term.term} 太短，会在无关文字里误报`)
    assert.match(term.deletedAt, /^\d{4}-\d{2}-\d{2}$/)
    assert.ok(term.commit.trim() !== '', `${term.term} 要写对应提交（或任务号）`)
    assert.ok(term.why.trim().length >= 10, `${term.term} 要写为什么删`)
    assert.ok(term.replacedBy.trim() !== '', `${term.term} 要写替代方案，否则读的人不知道现在该用什么`)
  }
  // 任务书点名但核过仍活着的词：不进口守卫，但必须有现场证据。
  for (const live of VERIFIED_STILL_LIVE) {
    assert.ok(live.where.includes(':') || live.where.includes('/'), `${live.term} 要给出证据位置`)
    assert.ok(live.note.trim().length >= 10)
  }
})

test('negative: a removed term written back into code turns the guard red and names the file', () => {
  const files = collectFiles()
  // 模拟「有人把 MAX_SEGMENTS 又写回 src/notes.js」。
  const injected = files.map((source) => (source.file === 'src/notes.js'
    ? { ...source, text: `${source.text}\nconst MAX_SEGMENTS = 8 // 加回来了\n` }
    : source))
  const { hits } = scan(injected)
  const named = hits.filter((hit) => hit.term === 'MAX_SEGMENTS' && hit.file === 'src/notes.js')
  assert.equal(named.length, 1, '必须点名 src/notes.js，而不是只报一句"有命中"')
  assert.ok(named[0].line > 1, '要给出行号')
  assert.match(named[0].text, /MAX_SEGMENTS/)
  // 白名单对别的文件不生效：写进 src 就是红的。
  assert.equal(scan(files).hits.length, 0, '未注入时仍然是绿的')
})

test('the guard itself is fast: one scan stays under the 2 s budget', () => {
  const files = collectFiles()
  const started = process.hrtime.bigint()
  scan(files)
  const ms = Number(process.hrtime.bigint() - started) / 1e6
  assert.ok(ms < 2000, `一次扫描 ${ms.toFixed(1)}ms，超过 2 秒预算`)
})
