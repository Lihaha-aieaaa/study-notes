/**
 * t91: the note detail renders through `web/render.js` — one module, one call.
 *
 * The renderer itself is covered by `test/render.test.js`; this file pins the
 * **wiring** (the note body is not printed as raw text any more) and re-checks
 * the two user fixtures end to end through the same module the UI imports.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { renderMarkdown } from '../web/render.js'

const ROOT = path.resolve(import.meta.dirname, '..')
const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
const fixture = (name) => fs.readFileSync(path.join(ROOT, 'test', 'fixtures', name), 'utf8')

test('the note detail renders Markdown through the shared module, not raw text', () => {
  // The one import route: the module the Host serves, loaded once.
  assert.match(client, /import\(WEB_ASSET_BASE \+ 'render\.js'\)/)
  assert.match(client, /function loadRenderer\(/)
  assert.match(client, /module\.renderMarkdown\(/)
  // The old raw-text body (`pre-wrap` div fed the note body directly) is gone
  // from the note detail; the component is used instead.
  // t136 给调用点加了 onWiki/materialId 两个属性（同一个组件、同一份正文），
  // 旧断言钉的是「一行写完」的字面形状；这里改成钉住语义：仍把 note 正文交给
  // MarkdownBody，且 [[…]] 的点击交给 onWikiTarget。
  assert.match(client, /h\(MarkdownBody, \{\s*markdown: openNoteDetail\.note\?\.body \?\? ''/)
  assert.match(client, /onWiki: onWikiTarget,/)
  assert.doesNotMatch(
    client,
    /className: 'sn-note-body', style: \{ whiteSpace: 'pre-wrap'[^}]*\},\s*openNoteDetail\.note\?\.body/,
    'the note body must not be printed as plain text any more',
  )
})

test('user-markdown-demo.md renders callouts, wiki links, formulas and code', () => {
  const html = renderMarkdown(fixture('user-markdown-demo.md'))
  assert.match(html, /<div class="callout"[^>]*data-kind="info"/, 'callout [!info] must become a callout block')
  assert.match(html, /class="wiki-link"[^>]*data-wiki="大嘴鸟画"/, '[[大嘴鸟画]] must become a wiki link')
  assert.match(html, /katex/, 'inline $…$ must produce KaTeX nodes')
  const code = /<pre[^>]*><code class="language-python">([\s\S]*?)<\/code><\/pre>/.exec(html)
  assert.ok(code !== null, 'the python fence must render as <pre><code class="language-python">')
  // Byte-for-byte: the fence body in the fixture (between ```python and ```).
  const source = fixture('user-markdown-demo.md')
  const fence = /```python\n([\s\S]*?)```/.exec(source)
  assert.ok(fence !== null, 'the fixture must contain a python fence')
  assert.equal(code[1], fence[1], 'the code block body must survive untouched (newlines, spacing)')
})

test('user-latex-demo.md renders \\frac, \\boxed, pmatrix, cases and Chinese \\text', () => {
  const html = renderMarkdown(fixture('user-latex-demo.md'))
  assert.match(html, /katex/, 'the fixture must produce KaTeX output')
  assert.match(html, /mfrac/, '\\frac must produce a fraction node')
  assert.match(html, /boxed|fbox/, '\\boxed must produce a box node')
  assert.match(html, /arraycolsep|pmatrix/, 'pmatrix must produce a matrix/array')
  assert.match(html, /cases|left\\\\\{/, 'cases must produce a brace layout')
  assert.match(html, /成绩/, 'Chinese \\text{成绩} must survive into the output')
  assert.match(html, /e\^|msup/, 'inline e^{i\\pi} must produce a superscript node')
})

test('a broken formula is shown, never swallowed', () => {
  for (const bad of ['$\\frac{1}{2$', '$\\notacommand{x}$']) {
    const html = renderMarkdown(`前文\n\n${bad}\n\n后文`)
    assert.match(html, /前文/, 'the paragraph before must survive')
    assert.match(html, /后文/, 'the paragraph after must survive')
    assert.match(html, /data-error="latex"|frac|notacommand/, `the broken formula must stay visible: ${bad}`)
  }
})

test('html: false — a <script> in a note never becomes a node', () => {
  const html = renderMarkdown('正文 <script>alert(1)</script> 结尾')
  assert.doesNotMatch(html, /<script/i, 'a script tag must be escaped, not emitted')
  assert.match(html, /&lt;script&gt;/, 'the tag is escaped text')
})
