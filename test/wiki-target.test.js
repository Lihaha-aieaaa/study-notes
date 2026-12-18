/**
 * `[[…]]` 目标解析（parseWikiTarget）的行为契约。
 *
 * 为什么单独测：这个纯函数**两个渲染引擎共用**——现在的 HTML 块编辑器，以及
 * 将来 C16 的单编辑器装饰层。C16 换引擎时只换「谁把点击传进来」，这里一行不变；
 * 所以先把它的行为钉死，换引擎时不用重测页码语义（2026-11-09 用户问是否会返工）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

const ROOT = path.resolve(import.meta.dirname, '..')
const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const start = source.indexOf('function parseWikiTarget')
const end = source.indexOf('function noteRecord', start)
assert.ok(start > 0 && end > start, 'parseWikiTarget / toChinesePage must exist')

const sandbox = {}
vm.createContext(sandbox)
vm.runInContext(`${source.slice(start, end)}\nthis.parseWikiTarget = parseWikiTarget`, sandbox)
// vm 里造出来的对象属于另一个 realm，原型不同，deepEqual 会判「结构相同但非引用相等」。
// 过一遍 JSON 变成当前 realm 的普通对象再比。
const { parseWikiTarget: rawParse } = sandbox
const parseWikiTarget = (value) => JSON.parse(JSON.stringify(rawParse(value)))

test('ASCII 页码：P.11 / p11 / P11#2', () => {
  assert.deepEqual(parseWikiTarget('P.11'), { kind: 'page', page: 11, para: null })
  assert.deepEqual(parseWikiTarget('p11'), { kind: 'page', page: 11, para: null })
  assert.deepEqual(parseWikiTarget('P.11#2'), { kind: 'page', page: 11, para: 2 })
})

test('中文页码：第十页 / 第二十一页 / 第 10 页', () => {
  assert.deepEqual(parseWikiTarget('第十页'), { kind: 'page', page: 10, para: null })
  assert.deepEqual(parseWikiTarget('第二十一页'), { kind: 'page', page: 21, para: null })
  assert.deepEqual(parseWikiTarget('第 10 页'), { kind: 'page', page: 10, para: null })
  assert.deepEqual(parseWikiTarget('第10页#3'), { kind: 'page', page: 10, para: 3 })
})

test('裸页码：11页', () => {
  assert.deepEqual(parseWikiTarget('11页'), { kind: 'page', page: 11, para: null })
})

test('不是页码的当笔记标题（「第3章」不许被当成第 3 页）', () => {
  assert.deepEqual(parseWikiTarget('第3章'), { kind: 'note', title: '第3章' })
  assert.deepEqual(parseWikiTarget('紧束缚(TB)：原子能级因跳跃 t 展宽成余弦能带'), {
    kind: 'note',
    title: '紧束缚(TB)：原子能级因跳跃 t 展宽成余弦能带',
  })
  assert.deepEqual(parseWikiTarget('   '), { kind: 'note', title: '' })
})

test('认不出的中文数字不硬猜（返回笔记标题）', () => {
  assert.deepEqual(parseWikiTarget('第好几页'), { kind: 'note', title: '第好几页' })
})

test('多来源写法：资料名:页码（[[week02:P.10]]）', () => {
  assert.deepEqual(parseWikiTarget('week02:P.10'), {
    kind: 'page',
    materialLabel: 'week02',
    page: 10,
    para: null,
  })
  assert.deepEqual(parseWikiTarget('紧束缚讲义:第 11 页#2'), {
    kind: 'page',
    materialLabel: '紧束缚讲义',
    page: 11,
    para: 2,
  })
  // 不带资料名时不产生 materialLabel（单来源笔记仍走默认资料）
  assert.equal(parseWikiTarget('P.10').materialLabel, undefined)
})
