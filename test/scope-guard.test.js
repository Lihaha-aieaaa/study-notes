/**
 * 组件作用域守卫的自证（2026-11-08）。
 *
 * 规则：脚本必须**先在真实事故形态上报红**，再对当前文件通过——只在自造样例上
 * 通过等于没验证（今天已经吃过一次亏）。
 *
 * 复现的真实事故：把笔记页的「最近打开」块误贴进图谱的 RegionPanel，
 * 里面引用了 NotesTab 的 viewMode → 真机 `viewMode is not defined`，图谱整页崩。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const SCRIPT = path.join(ROOT, 'scripts', 'check-scope.mjs')
const CLIENT = path.join(ROOT, 'client.js')

function run(file) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return { code: error.status ?? 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
}

test('当前 client.js 通过作用域检查', () => {
  const result = run(CLIENT)
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /作用域检查通过/)
})

test('把 state 贴进别的组件时，守卫报红并点名行号', () => {
  const source = fs.readFileSync(CLIENT, 'utf8')
  const lines = source.split('\n')
  // 在 RegionPanel（图谱页组件）里插一行使用 NotesTab 的 viewMode —— 就是那次事故。
  const start = lines.findIndex((line) => /^ {4}function RegionPanel\(/.test(line))
  assert.ok(start > 0, 'RegionPanel must exist')
  lines.splice(start + 3, 0, "      if (viewMode === 'recent') return null")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-guard-'))
  const broken = path.join(dir, 'client.js')
  fs.writeFileSync(broken, lines.join('\n'), 'utf8')
  const result = run(broken)
  assert.equal(result.code, 1, 'the guard must fail on the real accident shape')
  assert.match(result.stderr, /viewMode 属于 NotesTab，却出现在 RegionPanel/)
  fs.rmSync(dir, { recursive: true, force: true })
})
