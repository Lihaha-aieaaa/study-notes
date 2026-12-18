/**
 * The reader's paragraph joiner must not eat code.
 *
 * `groupLines` lives inside the reader page's inline script, where no test can
 * import it. The page therefore marks the function with `#region groupLines` /
 * `#endregion groupLines`, and this test lifts exactly that source and runs it
 * in Node — the same bytes the browser runs, so "code keeps its indentation and
 * blank lines" is a machine check rather than a look-at-the-screen check.
 *
 * @module study-notes/test/reader-code-block
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { extractMarkdown } from '../src/ingest/markdown.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const page = fs.readFileSync(path.join(ROOT, 'web', 'reader.html'), 'utf8')

/** Source between the page's `#reader-code:begin` / `#reader-code:end` markers. */
function markedBlock() {
  const begin = page.indexOf('// #reader-code:begin')
  const end = page.indexOf('// #reader-code:end')
  assert.ok(begin !== -1 && end > begin, 'reader.html must keep the marked #reader-code block')
  return page.slice(page.indexOf('\n', begin) + 1, end)
}

/**
 * The page's `groupLines` and `renderCodeBlock`, run here on the exact text the
 * browser runs. `renderCodeBlock` gets a three-property stand-in for `document`
 * — enough to see the element tree it builds; no DOM library in this repo, and
 * the element shape is all this test asks about.
 */
function loadReaderCode() {
  const documentStub = {
    createElement(tagName) {
      const node = { tagName: tagName.toUpperCase(), className: '', dataset: {}, children: [] }
      node.appendChild = (child) => node.children.push(child)
      return node
    },
  }
  return new Function('document', `${markedBlock()}\nreturn { groupLines, renderCodeBlock }`)(documentStub)
}

const { groupLines, renderCodeBlock } = loadReaderCode()

const prose = (blocks) => blocks.filter((block) => block.kind === 'text').map((block) => block.text)
const code = (blocks) => blocks.filter((block) => block.kind === 'code')

test('a fenced code block is kept whole: indentation, blank lines and all', () => {
  const text = ['说明一句话。', '```js', 'function add(a, b) {', '', '    return a + b', '}', '```', '后面还有一句。'].join('\n')
  const blocks = groupLines(text)
  const fenced = code(blocks)
  assert.equal(fenced.length, 1, 'one fence is one code block')
  assert.equal(fenced[0].lang, 'js', 'the fence tag becomes the language')
  assert.equal(
    fenced[0].text,
    ['function add(a, b) {', '', '    return a + b', '}'].join('\n'),
    'the body is copied line for line, inner blank line and indent included',
  )
  // The prose on both sides is still prose, and the fence lines are gone from it.
  assert.deepEqual(prose(blocks), ['说明一句话。', '后面还有一句。'])
  assert.ok(!prose(blocks).some((paragraph) => paragraph.includes('return')), 'code never leaks into a paragraph')
})

test('an unclosed fence keeps everything after it as code, and loses nothing', () => {
  const blocks = groupLines(['before.', '~~~python', 'x = 1', '  y = 2'].join('\n'))
  assert.deepEqual(prose(blocks), ['before.'])
  assert.equal(code(blocks).length, 1)
  assert.equal(code(blocks)[0].lang, 'python')
  assert.equal(code(blocks)[0].text, ['x = 1', '  y = 2'].join('\n'))
})

test('a four-space indented run is a code block, with relative indentation intact', () => {
  const blocks = groupLines(['说明。', '    for i in range(3):', '', '        print(i)', '正文继续。'].join('\n'))
  const indented = code(blocks)
  assert.equal(indented.length, 1)
  assert.equal(indented[0].lang, '', 'no fence means no language')
  assert.equal(
    indented[0].text,
    ['for i in range(3):', '', '    print(i)'].join('\n'),
    'the block indent (4 columns) goes, the nesting inside it stays',
  )
  assert.deepEqual(prose(blocks), ['说明。', '正文继续。'])
})

test('blank lines after a code block belong to the following prose, not to the code', () => {
  const blocks = groupLines(['    a = 1', '', '', '下一段。'].join('\n'))
  assert.equal(code(blocks).length, 1)
  assert.equal(code(blocks)[0].text, 'a = 1', 'trailing blank lines are not swallowed into the block')
  assert.deepEqual(prose(blocks), ['下一段。'])
})

test('prose keeps joining as before: no spaces added inside Chinese, flush on a sentence end', () => {
  const blocks = groupLines(['这是被 PDF 拆', '成两行的一句', '完整的话。', '新的一句。'].join('\n'))
  assert.deepEqual(prose(blocks), ['这是被 PDF 拆成两行的一句完整的话。', '新的一句。'])
})

test('an inline code span is never split across paragraphs, and its break becomes a space', () => {
  const blocks = groupLines(['调用 `read', 'File(path)` 就够。'].join('\n'))
  assert.deepEqual(prose(blocks), ['调用 `read File(path)` 就够。'], 'the span stays in one piece, joined by a space')
  assert.equal(code(blocks).length, 0, 'an inline span is not a block')
})

test('an over-long inline code span does not get cut at 160 characters either', () => {
  // Markdown turns a line ending inside a code span into a space (CommonMark),
  // so the span may gain one space — but it may not be cut in two, which the
  // 160-character flush does the moment the buffer grows past it.
  const inner = 'x'.repeat(200)
  const head = inner.slice(0, 170) // already past 160 on its own
  const tail = inner.slice(170)
  const blocks = groupLines([`前缀 \`${head}`, `${tail}\` 后缀。`].join('\n'))
  const paragraphs = prose(blocks)
  assert.equal(paragraphs.length, 1, 'the split limit waits until the span closes')
  assert.ok(paragraphs[0].includes(head), 'the head of the span arrives')
  assert.ok(paragraphs[0].includes(tail), 'and so does its tail, in the same paragraph')
  assert.ok(paragraphs[0].endsWith('后缀。'), 'the prose after the span is still attached')
})

test('the code block reaches the page as <pre><code class="language-…">, verbatim', () => {
  const pre = renderCodeBlock({ kind: 'code', lang: 'js', text: 'if (a < b) {\n\n    run()\n}' }, 7)
  assert.equal(pre.tagName, 'PRE', 'a <pre> is what preserves the whitespace')
  assert.equal(pre.className, 'block code', 'still a .block: selection and spacing depend on it')
  assert.equal(pre.dataset.block, '7', 'the selection layer numbers every block, code included')
  assert.equal(pre.children.length, 1)
  const [code] = pre.children
  assert.equal(code.tagName, 'CODE')
  assert.equal(code.className, 'language-js', 'the fence tag names the language')
  assert.equal(code.textContent, 'if (a < b) {\n\n    run()\n}', 'textContent, so `<` stays code and never becomes markup')
})

test('a fence tag is sanitised before it becomes a class name', () => {
  const pre = renderCodeBlock({ kind: 'code', lang: '"><script>x', text: 'y' }, 1)
  assert.equal(pre.children[0].className, 'language-scriptx', 'only identifier characters survive')
  const bare = renderCodeBlock({ kind: 'code', lang: '', text: 'y' }, 2)
  assert.equal(bare.children[0].className, '', 'no fence tag means no language class')
})

test('a real .md file keeps its code block from disk to page', () => {
  // The whole path, not a hand-made string: ingest → page.text → groupLines.
  const source = [
    '# 第一章',
    '',
    '下面是代码，缩进和空行都是它的一部分。',
    '',
    '```python',
    'def add(a, b):',
    '',
    '    return a + b',
    '```',
    '',
    '后面还有正文。',
  ].join('\n')
  const { pages, warnings } = extractMarkdown(Buffer.from(source, 'utf8'))
  assert.deepEqual(warnings, [])
  const blocks = groupLines(pages[0].text)
  const codeBlocks = blocks.filter((block) => block.kind === 'code')
  assert.equal(codeBlocks.length, 1)
  assert.equal(codeBlocks[0].lang, 'python')
  assert.equal(
    codeBlocks[0].text,
    ['def add(a, b):', '', '    return a + b'].join('\n'),
    'the blank line and the four-space body survive the whole path',
  )
  assert.deepEqual(
    blocks.filter((block) => block.kind === 'text').map((block) => block.text),
    ['下面是代码，缩进和空行都是它的一部分。', '后面还有正文。'],
  )
})

test('the page renders a code block as <pre><code class="language-…">', () => {
  // Structure, not copy: the tag pair is what keeps whitespace, and the class
  // is what names the language.
  assert.match(page, /createElement\('pre'\)/)
  assert.match(page, /className = 'language-' \+ lang/)
  assert.match(page, /code\.textContent = part\.text/, 'code goes in as text, never as markup')
  assert.match(page, /pre\.code\s*\{[^}]*white-space:\s*pre/, 'CSS must keep whitespace')
  assert.match(page, /pre\.code\s*\{[^}]*overflow-x:\s*auto/, 'wide code scrolls instead of wrapping')
})

test('the reader still treats a code block as a selectable block', () => {
  // `data-block` is what the selection layer reports as paragraph boundaries;
  // a code block with none would be invisible to 框选.
  assert.match(page, /pre\.dataset\.block = String\(blockIndex\)/)
  assert.match(page, /BLOCK_SELECTOR = 'p\.block, pre\.block, figure\.block, div\.block'/)
})

/**
 * Read the fences straight out of a file, without the ingest code — an
 * independent second opinion about "what is code in this file".
 *
 * @param {string} text
 * @returns {{ lang: string, text: string }[]}
 */
function fencesIn(text) {
  const found = []
  let open = null
  let body = []
  for (const line of text.split('\n')) {
    const match = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/.exec(line)
    if (open === null) {
      if (match !== null) {
        open = { marker: match[1], lang: match[2].trim().split(/\s+/)[0] ?? '' }
        body = []
      }
      continue
    }
    const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
    if (closer !== null && closer[1][0] === open.marker[0] && closer[1].length >= open.marker.length) {
      found.push({ lang: open.lang, text: body.join('\n') })
      open = null
      continue
    }
    body.push(line)
  }
  if (open !== null) found.push({ lang: open.lang, text: body.join('\n') })
  return found
}

test('every fenced block in the plugin\'s own markdown survives the whole path', () => {
  // Real files, not a fixture: the reader is where a student's own notes get
  // read, and README.md is a full document with nested and long code blocks.
  const sources = fs
    .readdirSync(ROOT)
    .filter((name) => name.endsWith('.md'))
    .map((name) => path.join(ROOT, name))
  let blocks = 0
  let files = 0
  for (const file of sources) {
    const raw = fs.readFileSync(file, 'utf8')
    const expected = fencesIn(raw)
    if (expected.length === 0) continue
    files += 1
    const rendered = extractMarkdown(Buffer.from(raw, 'utf8'), { baseDir: ROOT })
      .pages.flatMap((extracted) => groupLines(extracted.text))
    const renderedCode = rendered.filter((block) => block.kind === 'code')
    assert.equal(
      renderedCode.length,
      expected.length,
      `${path.basename(file)}: one rendered code block per fence, no more and no fewer`,
    )
    for (const [at, fence] of expected.entries()) {
      assert.equal(renderedCode[at].lang, fence.lang, `${path.basename(file)}: fence #${at + 1} keeps its language`)
      assert.equal(renderedCode[at].text, fence.text, `${path.basename(file)}: fence #${at + 1} keeps every byte`)
    }
    blocks += expected.length
  }
  assert.ok(files > 0 && blocks > 0, 'the plugin ships at least one markdown file with code in it')
})

