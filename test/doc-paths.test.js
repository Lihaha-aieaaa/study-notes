/**
 * Guard test (t39): a document must not point at a file that is not there.
 *
 * The user's rule (2026-11-08): this class of problem — a doc referencing a path
 * that moved or never existed — has to be checked continuously, not found by
 * hand every few weeks (t37 found three such references in the README).
 *
 * The analysis lives in `scripts/check-doc-paths.mjs` so the same code answers
 * both "is the repository clean?" and "would it catch a new one?".
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  WHITELIST,
  check,
  checkWhitelist,
  classifyReference,
  documents,
  extractReferences,
  globMatches,
  report,
  resolveReference,
} from '../scripts/check-doc-paths.mjs'

/** The real repository — the guard's actual subject. */
const REAL = check()

test('no document references a path that does not exist', () => {
  assert.deepEqual(
    REAL.violations.map((violation) => `${violation.file}:${violation.line} → ${violation.reference}`),
    [],
    `文档引用了不存在的路径（改文档，或把路径改对；不要加白名单糊过去）：\n${report(REAL)}`,
  )
})

test('the whitelist is doing work, not hiding problems', () => {
  assert.deepEqual(
    REAL.whitelistIssues.map((issue) => `[${issue.kind}] ${issue.pattern}: ${issue.problem}`),
    [],
    '白名单条目失效（要么它已经没用了，要么它豁免的东西已经存在了）：删掉对应条目',
  )
  // Every whitelist class must name a reason — an unexplained exemption is a bug.
  for (const entry of WHITELIST) {
    assert.ok(typeof entry.reason === 'string' && entry.reason.length >= 12, `白名单 ${entry.kind} 缺理由`)
  }
})

test('the standalone README and all shipped skill documents are covered', () => {
  const scanned = REAL.scanned
  assert.ok(scanned.includes('README.md'))
  const skills = fs.readdirSync(path.join(import.meta.dirname, '..', 'skills'))
    .filter((name) => name.endsWith('.md')).map((name) => 'skills/' + name).sort()
  assert.ok(skills.includes('skills/quiz.v4.md'))
  assert.deepEqual(scanned.filter((file) => file.startsWith('skills/')), skills)
  for (const file of scanned) {
    assert.ok(!file.includes('node_modules'), '不该扫 node_modules')
    assert.ok(!/\.(png|jpg|jpeg|webp)$/.test(file), '不该把截图当文档扫')
  }
  // The scan must not be vacuous: hundreds of references are checked today.
  assert.ok(REAL.references > 300, `只抽到 ${REAL.references} 条引用，抽取规则可能坏了`)
  assert.ok(REAL.counts.ok > 300, `只有 ${REAL.counts.ok} 条真实存在，抽取规则可能坏了`)
  assert.equal(REAL.counts.missing, 0)
  // Keep the reading visible in the test output for the next audit.
  console.log(report(REAL))
})

test('a missing backticked path is reported with file, line and reference', () => {
  const text = ['# 假文档', '', '见 `src/definitely-not-a-real-file-xyz.js` 这一行。'].join('\n')
  const result = check({ texts: [{ file: 'docs/fake.md', text }] })
  assert.equal(result.violations.length, 1)
  assert.equal(result.violations[0].file, 'docs/fake.md')
  assert.equal(result.violations[0].line, 3)
  assert.equal(result.violations[0].reference, 'src/definitely-not-a-real-file-xyz.js')
  assert.match(report(result), /docs\/fake\.md:3 → src\/definitely-not-a-real-file-xyz\.js/)

  // A missing tree row is caught too (that is how the README lists files).
  const tree = ['树：', '├── src/also-missing-file.js   # 注释'].join('\n')
  const treeResult = check({ texts: [{ file: 'README.md', text: tree }] })
  assert.equal(treeResult.violations.length, 1)
  assert.equal(treeResult.violations[0].reference, 'src/also-missing-file.js')

  // ...and real paths stay quiet.
  const real = check({ texts: [{ file: 'README.md', text: '`src/db.js`、`scripts/verify-tools.mjs`、├── src/order.js' }] })
  assert.deepEqual(real.violations, [])
})

test('line suffixes and suffix lists are line references, not file names', () => {
  for (const reference of ['src/db.js:23', 'src/db.js:23,154-155', 'src/figures.js:68']) {
    const { checkable } = classifyReference(reference)
    assert.ok(checkable !== null, `${reference} 应该被当成「路径 + 行号」`)
    assert.ok(resolveReference(checkable).exists, `${reference} 去掉行号后应能解析`)
  }
  const based = check({ texts: [{ file: 'README.md', text: '`src/db.js:23,154-155` 与 `web/reader.html:197,253,313`' }] })
  assert.deepEqual(based.violations, [])
})

test('each whitelist class excuses exactly what it says, with a reason', () => {
  const text = [
    '`scripts/*-record.json` glob 举例',
    '`src/client/conversation-draft.ts:172` 属于宿主仓库',
  ].join('\n')
  const result = check({ texts: [{ file: 'README.md', text }] })
  assert.deepEqual(result.violations, [])
  assert.deepEqual(Object.keys(result.whitelisted).sort(), ['glob', 'host-repo'])
  assert.deepEqual(result.whitelistIssues, [], '这些条目当前都在干活')
})

test('a dead whitelist entry is itself an error', () => {
  // Nothing is referenced at all → every class is unused → every entry is dead.
  const empty = check({ texts: [{ file: 'README.md', text: '没有路径引用。' }] })
  assert.equal(empty.whitelistIssues.length, WHITELIST.length)
  for (const issue of empty.whitelistIssues) assert.match(issue.problem, /失效/)

  // A glob that matches nothing is dead even when other classes are in use.
  const deadGlob = check({
    texts: [{
      file: 'README.md',
      text: '`scripts/*-record.json` 与 `src/db.js`',
    }],
  })
  assert.ok(
    !deadGlob.whitelistIssues.some((issue) => issue.kind === 'glob'),
    '`scripts/*-record.json` 现在还能匹配到 tool-call-record.json，glob 类不该报失效',
  )

  const brokenGlob = check({
    texts: [{ file: 'README.md', text: '`scripts/*-no-such-record.json` 与 `src/db.js`' }],
  })
  assert.ok(
    brokenGlob.whitelistIssues.some((issue) => issue.pattern.includes('*-no-such-record')),
    `glob 匹配不到真实文件时必须报错，实际：${JSON.stringify(brokenGlob.whitelistIssues)}`,
  )
})

test('an unrelated parent checkout cannot supply missing plugin files or docs', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-docpaths-'))
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }))
  const pluginRoot = path.join(parent, 'plugins', 'demo')
  for (const root of [parent, pluginRoot]) fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
  fs.writeFileSync(path.join(parent, 'docs', '学习笔记插件-external.md'), '`src/unrelated.js`')
  fs.writeFileSync(path.join(pluginRoot, 'README.md'), '`docs/学习笔记插件-external.md`')
  fs.writeFileSync(path.join(pluginRoot, 'docs', 'guide.md'), '`README.md`')
  const result = check({ pluginRoot })
  assert.deepEqual(result.scanned, ['README.md', 'docs/guide.md'])
  assert.deepEqual(result.violations.map((item) => item.reference), ['docs/学习笔记插件-external.md'])
  assert.equal(globMatches('docs/学习笔记插件-*.md', { pluginRoot }), 0)
})

test('retired screenshot, planned-file and placeholder exemptions no longer mask missing files', () => {
  const refs = ['evidence/20', 'web/course-graph-page.js', 'evidence/<sessionId>.json', 'src/client/missing.ts']
  const text = refs.map((ref) => '`' + ref + '`').join(' ')
  assert.deepEqual(check({ texts: [{ file: 'README.md', text }] }).violations.map((v) => v.reference), refs)
})

test('nested tree entries and runnable commands report missing files at the right line', () => {
  const text = [
    '├── src/ingest/',
    '│   └── pdf/',
    '│       ├── lexer.js',
    '│       └── missing.js',
    '└── scripts/',
    '    └── missing.mjs',
    'node --test test/db.test.js test/missing.test.js',
    'node scripts/missing.mjs --check',
  ].join('\n')
  const result = check({ texts: [{ file: 'README.md', text }] })
  assert.deepEqual(result.violations.map((v) => [v.line, v.reference]), [
    [4, 'src/ingest/pdf/missing.js'], [6, 'scripts/missing.mjs'],
    [7, 'test/missing.test.js'], [8, 'scripts/missing.mjs'],
  ])
})

test('extraction rules: what counts as a path and what does not', () => {
  const text = [
    '`node --test`、`npm run dev` 是命令，不是路径',
    '`src/db.js` 是路径',
    '`package.json` 是根文件',
    '`/study-notes/material/<id>` 是 URL，不是仓库路径',
    '`README.md` 是根文件',
  ].join('\n')
  const references = extractReferences(text, 'README.md').map((entry) => entry.reference)
  assert.deepEqual(references.sort(), ['README.md', 'package.json', 'src/db.js'].sort())

  const files = documents().map((file) => path.relative(path.resolve(import.meta.dirname, '..'), file))
  assert.ok(files.includes('README.md'))
  assert.ok(files.includes(path.join('skills', 'README.md')))
  assert.ok(files.every((file) => !file.startsWith('..')))
  assert.ok(!files.some((file) => file.includes('COUPLING.md')), 'COUPLING.md 由耦合守卫负责，这里不重复扫')
})

test('globMatches counts real files (the whitelist teeth depend on it)', () => {
  const pluginRoot = path.resolve(import.meta.dirname, '..')
  assert.ok(globMatches('scripts/*-record.json', { pluginRoot }) >= 1)
  assert.ok(globMatches('test/*.test.js', { pluginRoot }) >= 10)
  assert.ok(globMatches('src/ingest/**', { pluginRoot }) >= 10)
  assert.equal(globMatches('scripts/*-no-such-file.json', { pluginRoot }), 0)
})

test('checkWhitelist is the function the test trusts (unit level)', () => {
  const issues = checkWhitelist({ roots: {}, violations: [], whitelisted: {}, globs: new Map(), sources: [] })
  assert.equal(issues.length, WHITELIST.length, '零命中时每个类都算失效')
})
