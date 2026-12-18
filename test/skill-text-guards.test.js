/**
 * t66：`skills/*.md` 的文本守卫（四条，外加三条负例）。
 *
 * 为什么要有：t61/t62 写了 8 个 skill 文本（4 骨架 + 3 学科 + 对照表），
 * 但「学科不整段抄骨架」「提到的路径真存在」「四篇都写着判据红线」「学科不复述红线」
 * 这四件事当时只用一次性脚本证明过——下次谁改文本就没人拦。这里把它们变成测试。
 *
 * 刻意不写框架：四条断言 + 三条负例，全在这一个文件里。
 * 路径存在性**复用** `scripts/check-doc-paths.mjs`（`check({ texts })` 支持传文本），
 * 不另写一套抽取/解析。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { check as checkDocPaths } from '../scripts/check-doc-paths.mjs'

const SKILLS_DIR = path.join(import.meta.dirname, '..', 'skills')
// 骨架篇：每篇都要有「判据不许模型自改」小节，且彼此不许整段互抄。
// note.v1.md 是 2026-11-08 新增的「一张 note 长什么样」规范（依据用户真 Obsidian 笔记）。
const SKELETONS = ['explain.v1.md', 'quiz.v4.md', 'split.v2.md', 'graph.v1.md', 'note.v1.md', 'innovation.v1.md', 'sprint.v1.md']
const SUBJECTS = ['physics.v1.md', 'math.v1.md', 'general.v1.md']
const SHARED_HEADING = '判据不许模型自改'
const WINDOW = 16

/** 归一化：去掉所有空白（中英混排时换行与空格不影响"是不是同一段话"）。 */
const squash = (text) => String(text).replace(/\s+/g, '')

/** 读一个目录里所有 .md（name → text），负例用临时目录驱动同一套断言。 */
function readSkills(dir) {
  const files = {}
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.endsWith('.md')) files[name] = fs.readFileSync(path.join(dir, name), 'utf8')
  }
  return files
}

/**
 * 断言一：学科文件不得整段复制骨架。
 *
 * @param {Record<string, string>} files
 * @returns {{ file: string, skeleton: string, fragment: string, line: number }[]}
 */
function findCopiedFragments(files) {
  const hits = []
  for (const subject of SUBJECTS) {
    if (files[subject] === undefined) continue
    const subjectLines = files[subject].split('\n')
    const squashed = squash(files[subject])
    // 归一化后的第 i 个字符落在原文件哪一行 —— 窗口经常**跨行**，
    // 用「哪一行包含这个词」去找会得到 -1，现场行号就成了 0，报错的人不知道该改哪。
    const lineAt = []
    subjectLines.forEach((text, lineIndex) => {
      for (const _ of squash(text)) lineAt.push(lineIndex)
    })
    for (const skeleton of SKELETONS) {
      if (files[skeleton] === undefined) continue
      const reference = squash(files[skeleton])
      const seen = new Set()
      for (let index = 0; index + WINDOW <= squashed.length; index += 1) {
        const window = squashed.slice(index, index + WINDOW)
        if (seen.has(window) || !reference.includes(window)) continue
        seen.add(window)
        // 现场行：取这段窗口**起始字符**所在的行（跨行窗口就没有"包含它的那一行"）。
        const line = lineAt[index] ?? subjectLines.length - 1
        hits.push({ file: subject, skeleton, fragment: window, line: line + 1 })
      }
    }
  }
  return hits
}

/**
 * 断言四：学科不得复述骨架红线（同一句在两边各出现一次即红）。
 *
 * 「同一句」按**整行归一化后 ≥16 字**判定；短行（标题、标点）不算，
 * 否则每篇都会因为 `## 红线` 这种标题误报。
 *
 * @param {Record<string, string>} files
 * @returns {{ subject: string, skeleton: string, sentence: string }[]}
 */
function findRestatedSentences(files) {
  const hits = []
  for (const subject of SUBJECTS) {
    if (files[subject] === undefined) continue
    const subjectLines = files[subject].split('\n').map(squash).filter((line) => line.length >= WINDOW)
    for (const skeleton of SKELETONS) {
      if (files[skeleton] === undefined) continue
      const skeletonLines = new Set(files[skeleton].split('\n').map(squash).filter((line) => line.length >= WINDOW))
      for (const line of subjectLines) {
        if (skeletonLines.has(line)) hits.push({ subject, skeleton, sentence: line })
      }
    }
  }
  return hits
}

/**
 * 断言三：四篇骨架各自都写了「判据不许模型自改」。缺哪篇报哪篇。
 *
 * @param {Record<string, string>} files
 * @returns {string[]} 缺小节的骨架文件名
 */
function skeletonsMissingRedLine(files) {
  return SKELETONS.filter((name) => files[name] === undefined || !files[name].includes(SHARED_HEADING))
}

/** 三条断言合起来，给「当前语料」和「负例」共用。 */
function runGuards(files) {
  return {
    copied: findCopiedFragments(files),
    restated: findRestatedSentences(files),
    missingRedLine: skeletonsMissingRedLine(files),
  }
}

/** 把文本当 doc-paths 的输入：路径的"存在"照旧由那个守卫判定。 */
function pathsFor(files) {
  return checkDocPaths({
    texts: Object.entries(files).map(([name, text]) => ({
      file: `plugins/study-notes/skills/${name}`,
      text,
    })),
  })
}

test('the real skill texts pass all four guards', () => {
  const files = readSkills(SKILLS_DIR)
  // 八个文件都在（少一个就等于守卫没覆盖到，直接红）。
  // 留档旧版一并允许存在（quiz.v1 已被 v2 取代，但保留以便回滚）。
  assert.deepEqual(Object.keys(files).sort(), [...SKELETONS, ...SUBJECTS, 'README.md', 'split.v1.md', 'quiz.v1.md', 'quiz.v2.md', 'quiz.v3.md'].sort())

  const { copied, restated, missingRedLine } = runGuards(files)
  assert.deepEqual(copied.map((hit) => `${hit.file} ← ${hit.skeleton}:${hit.line} ${hit.fragment}`), [],
    '学科文件不许整段复制骨架（≥16 字连续片段）')
  assert.deepEqual(restated.map((hit) => `${hit.subject} 复述了 ${hit.skeleton}：${hit.sentence}`), [],
    '学科文件不许复述骨架红线')
  assert.deepEqual(missingRedLine, [], '四篇骨架都必须有「判据不许模型自改」小节')

  const paths = pathsFor(files)
  assert.deepEqual(
    paths.violations.map((violation) => `${violation.file}:${violation.line} ${violation.reference}`),
    [],
    'skills 里提到的仓库路径必须真实存在',
  )
  assert.ok(paths.references > 0, '至少要真的抽到一些路径引用，否则这条守卫是空的')
})

test('negative 1: a paragraph copied from a skeleton into a subject file goes red', () => {
  const files = readSkills(SKILLS_DIR)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-guard-copy-'))
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
    // 故意把讲解骨架里的一整段抄进物理学科文件。
    const stolen = files['explain.v1.md']
      .split('\n')
      .filter((line) => squash(line).length >= WINDOW)
      .slice(2, 4)
      .join('\n')
    fs.appendFileSync(path.join(dir, 'physics.v1.md'), `\n\n${stolen}\n`)

    const guarded = runGuards(readSkills(dir))
    assert.ok(guarded.copied.length > 0, '抄段必须被判红')
    assert.equal(guarded.copied[0].skeleton, 'explain.v1.md')
    assert.ok(guarded.copied[0].fragment.length >= WINDOW)
    assert.ok(guarded.copied[0].line > 0, '要能给出现场行号')
    // 负例结束后，真实语料仍然是绿的（没被测试改坏）。
    assert.deepEqual(runGuards(files).copied, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('negative 2: a path that does not exist in a skill file goes red', () => {
  const files = readSkills(SKILLS_DIR)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-guard-path-'))
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
    fs.appendFileSync(path.join(dir, 'math.v1.md'), '\n\n参见 `src/no-such-module.js` 与 `test/nope/missing.test.js`。\n')

    const guarded = pathsFor(readSkills(dir))
    const missing = guarded.violations.map((violation) => violation.reference).sort()
    assert.deepEqual(missing, ['src/no-such-module.js', 'test/nope/missing.test.js'])
    // 真语料仍然没有缺路径。
    assert.equal(pathsFor(files).counts.missing, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('negative 4: restating a skeleton red-line sentence in a subject file goes red', () => {
  const files = readSkills(SKILLS_DIR)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-guard-restate-'))
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
    // 把讲解骨架里「判据红线」那一段的整句搬进物理学科文件（一字不改）。
    const redLines = files['explain.v1.md']
      .split('\n')
      .filter((line) => squash(line).length >= WINDOW)
      .slice(-3)
    assert.ok(redLines.length > 0)
    fs.appendFileSync(path.join(dir, 'physics.v1.md'), `\n\n${redLines.join('\n')}\n`)

    const guarded = runGuards(readSkills(dir))
    assert.ok(guarded.restated.length > 0, '整句复述必须被判红')
    assert.equal(guarded.restated[0].subject, 'physics.v1.md')
    assert.equal(guarded.restated[0].skeleton, 'explain.v1.md')
    assert.deepEqual(runGuards(files).restated, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('negative 3: deleting the judgment red-line section from a skeleton goes red', () => {
  const files = readSkills(SKILLS_DIR)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-guard-redline-'))
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
    // 把出题骨架里那一节整段删掉（标题与它的正文一起）。
    const lines = fs.readFileSync(path.join(dir, 'quiz.v4.md'), 'utf8').split('\n')
    const start = lines.findIndex((line) => line.includes(SHARED_HEADING))
    assert.ok(start >= 0, '前提：出题骨架里本来有这一节')
    let end = start + 1
    while (end < lines.length && !(lines[end].startsWith('## ') && !lines[end].includes(SHARED_HEADING))) end += 1
    lines.splice(start, end - start)
    fs.writeFileSync(path.join(dir, 'quiz.v4.md'), lines.join('\n'))

    assert.deepEqual(runGuards(readSkills(dir)).missingRedLine, ['quiz.v4.md'])
    assert.deepEqual(runGuards(files).missingRedLine, [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
