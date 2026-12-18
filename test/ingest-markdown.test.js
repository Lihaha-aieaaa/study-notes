/**
 * Markdown ingest (t81).
 *
 * `.md` is an **input** format now: the student's own notes are Markdown, so a
 * note file has to be readable as material too. The rules under test are the one
 * the task fixed: `#` is a chapter, `##`/`###` are sections, a file with no
 * heading is one chapter, fenced code and `$math$` survive byte for byte, image
 * references either become figures or leave an explicit `[图: alt]`, and front
 * matter becomes metadata without ever rejecting the body.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SUPPORTED_FORMATS, detectFormat, ingestMaterial } from '../src/ingest/index.js'
import { extractMarkdown } from '../src/ingest/markdown.js'
import { ensureLayout, layout } from '../src/paths.js'

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d494844520000000100000001080200000090775' +
  '3de0000000c4944415408d763f8ffff3f0005fe02fea735c8e10000000049454e44ae426082',
  'hex',
)

/** Create a throwaway data directory, run `body`, always clean up. */
function withDataDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-markdown-'))
  try {
    return body({ root: dir, paths: ensureLayout(layout(path.join(dir, 'data'))) })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Write a file under the temp root, returning its absolute path. */
function writeFile(root, name, content) {
  const file = path.join(root, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

test('a .md file is a supported format and reflows per chapter, not per page', () => {
  assert.equal(SUPPORTED_FORMATS['.md'], 'markdown')
  assert.equal(SUPPORTED_FORMATS['.markdown'], 'markdown')
  assert.equal(detectFormat('/books/我的笔记.MD'), 'markdown')
  assert.equal(detectFormat('/books/notes.markdown'), 'markdown')

  withDataDir(({ root, paths }) => {
    const file = writeFile(root, 'notes.md', '# 勾股定理\n\n直角三角形两直角边平方和等于斜边平方。\n')
    const result = ingestMaterial({ filePath: file, paths })
    // The EPUB path: chapter units, the same reflow renderer, no third layout.
    assert.equal(result.format, 'markdown')
    assert.equal(result.unit, 'chapter')
    assert.equal(result.pageCount, 1)
    assert.equal(result.pages[0].name, '勾股定理')
    assert.equal(result.pages[0].text, '直角三角形两直角边平方和等于斜边平方。')
    // A text file cannot be a scan; saying so would send the reader to paid OCR.
    assert.equal(result.scanned, false)
  })
})

test('`#` is a chapter, `##`/`###` are sections of it', () => {
  const md = [
    '# 第一章 有理数',
    '',
    '引入段落。',
    '',
    '## 1.1 正数和负数',
    '',
    '正文一。',
    '',
    '### 例题',
    '',
    '正文二。',
    '',
    '# 第二章 整式',
    '',
    '第二章正文。',
  ].join('\n')

  const { pages } = extractMarkdown(Buffer.from(md, 'utf8'))
  assert.equal(pages.length, 2)
  assert.equal(pages[0].name, '第一章 有理数')
  assert.deepEqual(pages[0].sections, [
    { level: 2, title: '1.1 正数和负数' },
    { level: 3, title: '例题' },
  ])
  assert.equal(pages[1].name, '第二章 整式')
  // Heading text stays in the body so the reader shows it in place.
  assert.match(pages[0].text, /引入段落。/)
  assert.match(pages[0].text, /1\.1 正数和负数/)
  assert.match(pages[0].text, /例题/)
})

test('a file with no heading is one chapter — no error, no invented structure', () => {
  const { pages, warnings } = extractMarkdown(
    Buffer.from('只是随手记的一段话。\n\n第二段。\n', 'utf8'),
  )
  assert.equal(pages.length, 1)
  assert.deepEqual(pages[0].sections, [])
  assert.equal(pages[0].name, '只是随手记的一段话。')
  assert.equal(warnings.length, 0)
  // Both paragraphs are present, untouched.
  assert.match(pages[0].text, /只是随手记的一段话。/)
  assert.match(pages[0].text, /第二段。/)
})

test('fenced code keeps every line and every space', () => {
  const md = [
    '下面是一段代码：',
    '',
    '```js',
    'function f(a) {',
    '    if (a > 1) {',
    '        return a',
    '    }',
    '',
    '    return 0',
    '}',
    '```',
    '',
    '代码之后。',
  ].join('\n')

  const { pages } = extractMarkdown(Buffer.from(md, 'utf8'))
  const text = pages[0].text
  // The four-space indentation is the whole point: a paragraph joiner would eat it.
  assert.ok(text.includes('    if (a > 1) {'), `indentation lost:\n${text}`)
  assert.ok(text.includes('        return a'))
  // The blank line inside the fence survives, so the code is not one blob.
  assert.ok(text.includes('    }\n\n    return 0'), `code lines merged:\n${text}`)
  // And the fence itself is still there, so the block is recognisable as code.
  assert.ok(text.includes('```js'))
})

test('`$…$` and `$$…$$` are carried through unchanged', () => {
  const md = [
    '# 公式',
    '',
    '行内公式 $a^2 + b^2 = c^2$ 保留原样。',
    '',
    '$$',
    '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
    '',
    'a + b',
    '$$',
    '',
    '块后正文。',
  ].join('\n')

  const { pages } = extractMarkdown(Buffer.from(md, 'utf8'))
  const text = pages[0].text
  assert.ok(text.includes('$a^2 + b^2 = c^2$'), `inline maths rewritten:\n${text}`)
  assert.ok(text.includes('\\int_0^1 x^2 \\, dx = \\frac{1}{3}'), 'display maths rewritten')
  // A blank line inside `$$ … $$` is part of the formula, not a paragraph break.
  assert.ok(/\$\$\n[^]*\\frac\{1\}\{3\}\n\na \+ b\n\$\$/.test(text), `display maths split:\n${text}`)
  // No `[公式]` marker: the formula is readable text, not an unrecovered one.
  assert.equal(pages[0].placeholders.formula, 0)
})

test('an image that resolves becomes a figure; one that does not leaves [图: alt]', () => {
  withDataDir(({ root }) => {
    writeFile(root, 'assets/triangle.png', PNG)
    const md = [
      '# 图',
      '',
      '先看图：![](assets/triangle.png)',
      '',
      '再看这张：![三角形示意图](assets/missing.png)',
    ].join('\n')
    writeFile(root, 'note.md', md)

    const { pages, warnings } = extractMarkdown(
      Buffer.from(md, 'utf8'),
      { baseDir: root },
    )
    const [page] = pages
    // Resolved: a `[图]` marker in place — the exact token the reader splits on.
    assert.ok(page.text.includes('先看图：[图]'), page.text)
    assert.equal(page.images.length, 2)
    assert.equal(page.images[0].ok, true)
    assert.equal(page.images[0].ext, 'png')
    assert.ok(Buffer.isBuffer(page.images[0].data))
    assert.equal(page.images[0].offset, page.text.indexOf('[图]'))
    // Unresolved: named in place, with the alt text kept, and not silently gone.
    assert.ok(page.text.includes('[图: 三角形示意图]'), page.text)
    assert.equal(page.images[1].ok, false)
    assert.equal(page.images[1].reason, 'missing-file')
    assert.ok(warnings.some((line) => line.includes('assets/missing.png')), warnings.join('\n'))
    assert.equal(page.placeholders.image, 1)
  })
})

test('a resolved figure really lands in the assets directory with a URL', () => {
  withDataDir(({ root, paths }) => {
    writeFile(root, 'img/triangle.png', PNG)
    const file = writeFile(root, 'note.md', '# 图\n\n![](img/triangle.png)\n')
    const result = ingestMaterial({ filePath: file, paths })

    const [image] = result.pages[0].images
    assert.equal(image.ok, true)
    assert.match(String(image.url), new RegExp(`^/study-notes/assets/${result.id}/fig-00\\d\\.png$`))
    const onDisk = path.join(paths.assetsDir, result.id, `fig-001.png`)
    assert.ok(fs.existsSync(onDisk), `figure not written: ${onDisk}`)
    assert.deepEqual(fs.readFileSync(onDisk), PNG)
    // The bytes are replaced by a URL, so the cache never carries the image.
    assert.equal(image.data, undefined)
  })
})

test('an image outside the material directory is refused, not read', () => {
  withDataDir(({ root }) => {
    const outside = path.join(path.dirname(root), 'secret.png')
    fs.writeFileSync(outside, PNG)
    try {
      const md = '# 图\n\n![](../secret.png)\n'
      const { pages, warnings } = extractMarkdown(Buffer.from(md, 'utf8'), {
        baseDir: path.join(root, 'notes'),
      })
      assert.equal(pages[0].images[0].ok, false)
      assert.equal(pages[0].images[0].reason, 'outside-material-directory')
      assert.ok(pages[0].text.includes('[图: ../secret.png]'))
      assert.ok(warnings.length > 0)
    } finally {
      fs.rmSync(outside, { force: true })
    }
  })
})

test('front matter becomes metadata and the body still parses', () => {
  withDataDir(({ root, paths }) => {
    const md = [
      '---',
      'title: 我的数学笔记',
      'subject: 数学',
      'grade: 八年级',
      'tags: 勾股定理, 复习',
      '---',
      '',
      '# 第一节',
      '',
      '正文。',
    ].join('\n')
    const file = writeFile(root, 'note.md', md)
    const result = ingestMaterial({ filePath: file, paths })

    assert.equal(result.frontmatter.title, '我的数学笔记')
    assert.equal(result.frontmatter.tags, '勾股定理, 复习')
    // Front matter names the material; the file name does not override it.
    assert.equal(result.title, '我的数学笔记')
    // Values that the path could not know are carried into metadata, and the
    // provenance says where they came from.
    assert.equal(result.metadata.subject, '数学')
    assert.equal(result.metadata.evidence.subject, 'frontmatter')
  })
})

test('broken front matter is ignored with a reason, never a rejected file', () => {
  const md = [
    '---',
    'title: 有问题的元数据',
    '这一行不是 key: value',
    '---',
    '',
    '正文照旧。',
  ].join('\n')
  const { pages, warnings, frontmatter } = extractMarkdown(Buffer.from(md, 'utf8'))
  assert.equal(frontmatter, null)
  assert.ok(warnings.some((line) => line.includes('frontmatter')), warnings.join('\n'))
  // The body is still there — losing the student's text over a bad header would
  // be the worst possible outcome.
  assert.match(pages[0].text, /正文照旧。/)
})

test('an unterminated front matter fence is treated as body text', () => {
  const { pages, warnings } = extractMarkdown(Buffer.from('---\ntitle: 没有结尾\n\n正文。\n', 'utf8'))
  assert.ok(warnings.some((line) => line.includes('frontmatter')))
  assert.match(pages[0].text, /没有结尾/)
  assert.match(pages[0].text, /正文。/)
})
