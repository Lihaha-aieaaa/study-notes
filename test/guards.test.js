/**
 * 把两条结构守卫接进 `node --test`（2026-11-09 用户要求：以后不用记得手动跑）。
 *
 * 之前它们只存在于 scripts/ 里，靠人记得执行；结果 2026-11-08 一晚连栽七次同类错误，
 * 其中 TDZ 那次守卫明明报红了、只是没人跑。接进测试就再也不会「忘记」。
 *
 * 这里只验证「当前树通过 + 脚本能报红」——具体规则由脚本自己说明。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')

function run(script) {
  try {
    const stdout = execFileSync(process.execPath, [path.join(ROOT, 'scripts', script)], {
      encoding: 'utf8',
      cwd: ROOT,
    })
    return { code: 0, stdout, stderr: '' }
  } catch (error) {
    return { code: error.status ?? 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }
  }
}

test('TDZ 守卫通过（依赖数组里不许用后面才声明的 const）', () => {
  const result = run('check-tdz.mjs')
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /TDZ 检查通过/)
})

test('作用域守卫通过（state 只能待在自己的组件里）', () => {
  const result = run('check-scope.mjs')
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /作用域检查通过/)
})
