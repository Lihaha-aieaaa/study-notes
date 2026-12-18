/**
 * The human search box: one filter for the graph and the note list.
 *
 * `client.js` is a browser module, so the rules live in one marked block
 * (`// #search:begin` … `// #search:end`) and this test runs **that exact
 * text** in Node. Nothing is copied: if the block moves or changes shape, the
 * extraction fails here first.
 *
 * Design §4.1.2.1: 标题 / 正文关键词 / tag / 页码（`P.44`、`44`），输入即筛，
 * 不做模糊联想；筛不到要说清「0 条（当前筛选：…）」。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

const begin = source.indexOf('// #search:begin')
const end = source.indexOf('// #search:end')
assert.ok(begin !== -1 && end > begin, 'client.js must keep the marked #search block')

const rules = (() => {
  const block = source.slice(source.indexOf('\n', begin) + 1, end)
  const factory = new Function(
    `${block}\nreturn { searchNotesUrl, parseSearchQuery, matchesRecord, describeFilter, filterRecords }`,
  )
  return factory()
})()

/** Two notes that differ in every field the filter can look at. */
const NOTES = [
  {
    id: 'n-1',
    title: '勾股定理的逆定理',
    body: '如果三角形三边满足 a² + b² = c²，那么这个三角形是直角三角形．',
    tags: ['勾股定理', '直角三角形'],
    page: 44,
    origin: 'model',
  },
  {
    id: 'n-2',
    title: '热力学第一定律',
    body: '内能的变化等于吸热减去对外做功：ΔU = Q − W．',
    tags: ['热力学'],
    page: 87,
    origin: 'user',
  },
]

test('来源筛选已删（2026-11-08 用户判定无意义）', () => {
  // 保留反向断言：三个词不许回来。
  for (const gone of ['只看我改的', '只看模型加的', 'SOURCE_FILTERS']) {
    assert.ok(!source.includes(gone), `deleted source filter came back: ${gone}`)
  }
})

test('a title word matches (and only the note whose title has it)', () => {
  const result = rules.filterRecords(NOTES, '逆定理', 'all')
  assert.deepEqual(result.rows.map((row) => row.id), ['n-1'])
})

test('a body keyword matches, without repeating it in the title', () => {
  const result = rules.filterRecords(NOTES, '对外做功', 'all')
  assert.deepEqual(result.rows.map((row) => row.id), ['n-2'])
})

test('tag: matches the tag, not just any word in the text', () => {
  const result = rules.filterRecords(NOTES, 'tag:热力学', 'all')
  assert.deepEqual(result.rows.map((row) => row.id), ['n-2'])
  // A bare word also looks at tags (the design says tag is one of the four
  // things a plain query searches).
  assert.deepEqual(rules.filterRecords(NOTES, '直角三角形', 'all').rows.map((row) => row.id), ['n-1'])
})

test('a page number matches in both spellings the design lists', () => {
  assert.deepEqual(rules.filterRecords(NOTES, 'P.44', 'all').rows.map((row) => row.id), ['n-1'])
  assert.deepEqual(rules.filterRecords(NOTES, '44', 'all').rows.map((row) => row.id), ['n-1'])
  assert.deepEqual(rules.filterRecords(NOTES, '第87页', 'all').rows.map((row) => row.id), ['n-2'])
})

test('terms combine with AND (tag + page + word)', () => {
  assert.deepEqual(rules.filterRecords(NOTES, 'tag:勾股定理 P.44', 'all').rows.map((row) => row.id), ['n-1'])
  assert.deepEqual(rules.filterRecords(NOTES, '勾股定理 热力学', 'all').rows.length, 0)
})

test('an empty result says what the filter was, and never hides it', () => {
  const result = rules.filterRecords(NOTES, 'tag:不存在的词', 'all')
  assert.equal(result.shown, 0)
  assert.equal(result.total, 2)
  assert.equal(result.filtered, true)
  assert.equal(result.describe, 'tag:不存在的词')
  // The zero line is built from this, so it cannot be blank.
  assert.match(result.describe, /tag:不存在的词/)
})

test('an unfiltered list is not announced as a filter', () => {
  const result = rules.filterRecords(NOTES, '   ', 'all')
  assert.equal(result.shown, 2)
  assert.equal(result.filtered, false)
  assert.equal(result.describe, '')
})

test('the query is literal: no stemming, no synonyms, no fuzzy expansion', () => {
  const parsed = rules.parseSearchQuery('热力')
  assert.deepEqual(parsed.terms, [{ kind: 'text', value: '热力' }])
  // 「热力学」 contains 「热力」 — substring, but nothing broader.
  assert.deepEqual(rules.filterRecords(NOTES, '热力', 'all').rows.map((row) => row.id), ['n-2'])
  assert.equal(rules.filterRecords(NOTES, '热学', 'all').rows.length, 0)
  // No completion machinery anywhere in the client half: no datalist, no
  // combobox role (the input is a plain search field with autoComplete off).
  assert.doesNotMatch(source, /datalist=/i)
  assert.doesNotMatch(source, /role="combobox"/i)
})

test('the note list asks the Host, with the query on the wire', () => {
  assert.equal(rules.searchNotesUrl({}), '/study-notes/note?limit=100')
  assert.equal(rules.searchNotesUrl({ limit: 50, query: '  ' }), '/study-notes/note?limit=50')
  assert.equal(
    rules.searchNotesUrl({ query: '百里挑一的锚词', limit: 100 }),
    '/study-notes/note?limit=100&query=' + encodeURIComponent('百里挑一的锚词'),
  )
})
