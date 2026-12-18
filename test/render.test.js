/**
 * `web/render.js` — the note body renderer.
 *
 * Two kinds of test here, and they are not interchangeable:
 *
 * 1. **Real fixtures.** `fixtures/user-markdown-demo.md` and
 *    `fixtures/user-latex-demo.md` are the user's own hand-written notes, kept
 *    read-only. They are the only evidence that the renderer survives what a
 *    person actually types (`[! success]` with a space, `>>###也不行啊` without
 *    one, `$\cancel{…}$`, `[[]]` with nothing inside). Every assertion below
 *    names the structure, never the prose: headings, `class` names, `data-*`
 *    attributes.
 * 2. **Synthetic probes.** Syntax the fixtures do not happen to contain —
 *    tables, `\(…\)`, a broken formula, a `<script>` tag. Each one is a
 *    document of two or three lines, so a failure says exactly which rule broke.
 *
 * The security test at the bottom is the one that must never be deleted: it is
 * the only mechanical proof that the body is parsed with `html: false`.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as renderer from '../web/render.js'

const { renderMarkdown } = renderer

test('editor table previews reuse Markdown rendering and retain editable source line boundaries', () => {
  const table = [
    '| 组分 | 主要过程 | 主导波段 |',
    '|---|---|---|',
    '| 恒星 | 黑体式热辐射 | UV–光学–红外 |',
    '| 星际介质（ISM） | $|x|$ 与 [[目标|别名]] | 红外 |',
  ].join('\n')
  const source = ['```md', table, '```', '', table, '', '普通段落'].join('\n')
  const previews = renderer.renderMarkdownTables(source)
  assert.equal(previews.length, 1)
  const [{ fromLine, toLine, html }] = previews
  assert.equal(source.split('\n').slice(fromLine, toLine).join('\n'), table)
  assert.equal(html, renderMarkdown(table))
  assert.equal((html.match(/<th>/g) ?? []).length, 3)
  assert.match(html, /class="katex"/)
  assert.match(html, /data-wiki="目标"/)
})

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RENDER_PATH = path.join(HERE, '..', 'web', 'render.js')
const FIXTURES = path.join(HERE, 'fixtures')

const readFixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8')

const markdownDemo = readFixture('user-markdown-demo.md')
const latexDemo = readFixture('user-latex-demo.md')

/** Count non-overlapping matches. */
function count(haystack, needle) {
  return haystack.split(needle).length - 1
}

// Pipes inside supported math delimiters are formula text: no extra escaping required.
test('表格内的狄拉克符号与绝对值保留两列，完整渲染且不泄漏美元定界符', () => {
  const html = renderMarkdown(String.raw`| 态 | 能量 |
|---|---|
| $\langle A|\hat H|B\rangle$ | $-t$ |
| $|x|$ | $t$ |`)
  assert.equal(count(html, '<th>'), 2)
  const cells = [...html.matchAll(/<td>([\s\S]*?)<\/td>/g)].map(match => match[1])
  assert.equal(cells.length, 4)
  for (const cell of cells) {
    assert.match(cell, /class="katex"/)
    assert.doesNotMatch(cell, /\$/)
  }
  for (const [index, latex] of [String.raw`\langle A|\hat H|B\rangle`, '-t', '|x|', 't'].entries()) {
    assert.ok(cells[index].includes(`<annotation encoding="application/x-tex">${latex}</annotation>`))
  }
})

test('数学表头、display 定界符、对齐及嵌套引用沿用现有表格语义', () => {
  const table = String.raw`| $|x|$ | 值 |
|:---|---:|
| $$\langle A|B\rangle$$ | \(|y|\) |
| \[|z|\] | $2$ |`
  for (const source of [table, table.split('\n').map(line => '> ' + line).join('\n')]) {
    const html = renderMarkdown(source)
    assert.equal((html.match(/<th\b/g) ?? []).length, 2)
    assert.equal((html.match(/<td\b/g) ?? []).length, 4)
    assert.equal(count(html, 'class="katex"'), 5)
    assert.equal(count(html, 'class="katex-display"'), 2)
    assert.match(html, /<th style="text-align:left"><span class="katex"/)
    assert.match(html, /<td style="text-align:right"><span class="katex"/)
    assert.doesNotMatch(html, /\$/)
  }
})

test('表格保护不改代码、转义美元和公式里的反斜杠，也不吞普通列分隔符', () => {
  const html = renderMarkdown([
    '| 文本 | 值 |', '|---|---|',
    String.raw`| \$5 | 价格 |`,
    '| `$a\\|b$` | 代码 |',
    String.raw`| $\|x\|$ | 范数 |`,
  ].join('\n'))
  assert.equal((html.match(/<td\b/g) ?? []).length, 6)
  assert.match(html, /<td>\$5<\/td>\n<td>价格<\/td>/)
  assert.match(html, /<td><code>\$a\|b\$<\/code><\/td>\n<td>代码<\/td>/)
  assert.ok(html.includes(String.raw`<annotation encoding="application/x-tex">\|x\|</annotation>`))
  assert.match(html, /<td>范数<\/td>/)
  const code = '| $|x|$ | $2$ |\n|---|---|\n'
  assert.equal(firstCodeBlock(renderMarkdown('```md\n' + code + '```')), code)
})

test('未闭合数学仍可见，无效公式完整回退，临时字符不泄漏到后续渲染', () => {
  const source = String.raw`| 态 | 值 |
|---|---|
| $unfinished | tail |
| $\notacommand{x}|y$ | end |`
  const html = renderMarkdown(source)
  assert.match(html, /<td>\$unfinished<\/td>\n<td>tail<\/td>/)
  assert.match(html, /data-error="latex">\$\\notacommand\{x\}\|y\$<\/span><\/td>\n<td>end<\/td>/)
  assert.doesNotMatch(html, /\u0000/)
  assert.equal(renderMarkdown(source), html)
  assert.equal(renderMarkdown('| a | b |\n|---|---|\n| c | d |').match(/<td>[\s\S]*?<\/td>/g).join(''), '<td>c</td><td>d</td>')
})

test('表格内 wiki 别名、图片和行内代码的竖线不再切列，兼容原有转义写法', () => {
  const source = [
    '| 内容 | 值 |', '|---|---|',
    '| [[note#标题|别名]] | a |',
    String.raw`| [[note#标题\|别名]] | b |`,
    '| ![[图.png|说明]] | c |',
    '| `a|b` | d |',
    '| ``a`|b`` | e |',
    '| `$|x|$` | f |',
    '| `a\\|b` | g |',
  ].join('\n')
  const html = renderMarkdown(source)
  assert.equal(count(html, '<td>'), 14)
  assert.equal(count(html, '<a class="wiki-link" data-wiki="note#标题">别名</a>'), 2)
  assert.match(html, /<td><img class="wiki-image" data-embed-image="图.png" alt="图.png"><\/td>/)
  assert.equal(count(html, '<code>a|b</code>'), 2)
  assert.match(html, /<code>a`\|b<\/code>/)
  assert.match(html, /<code>\$\|x\|\$<\/code>/)
  assert.equal(count(html, 'class="katex"'), 0, '代码里的美元符号仍是代码')
  for (const label of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) assert.ok(html.includes(`<td>${label}</td>`))
})

test('普通链接与图片内的竖线留在单元格，链接里的公式不抛解析异常', () => {
  const source = String.raw`| 引用 | 值 |
|---|---|
| [a|b](https://example.com/a|b) | a |
| [$\langle A|B\rangle$](https://example.com) | b |
| ![a|b](/图.png) | c |`
  const html = renderMarkdown(source)
  assert.equal(count(html, '<td>'), 6)
  // Keep markdown-it's existing URL encoding; only the table split changes.
  assert.match(html, /<a href="https:\/\/example.com\/a%7Cb">a\|b<\/a>/)
  assert.match(html, /<a href="https:\/\/example.com"><span class="katex"/)
  assert.match(html, /alt="a\|b"/)
  assert.equal(count(html, 'class="katex"'), 1)
  assert.match(renderMarkdown('[$|x|$](https://example.com)'), /<a href="https:\/\/example.com"><span class="katex"/)
  const nested = renderMarkdown('[看[[note|名字]]](https://example.com)')
  assert.equal(count(nested, '<a '), 1, '普通链接内不能生成嵌套的 a 标签')
})

test('数学闭合定界符按反斜杠奇偶判断，未闭合内容不能越过链接边界', () => {
  const html = renderMarkdown(String.raw`前 $$a\\$$ 后 $x+\$1$ 末`)
  assert.equal(count(html, 'class="katex"'), 2)
  assert.equal(count(html, 'class="katex-display"'), 1)
  assert.ok(html.includes(String.raw`<annotation encoding="application/x-tex">a\\</annotation>`))
  assert.match(html, / 后 .* 末/s)
  const unmatched = renderMarkdown('[价格 $5](https://example.com) 后 $')
  assert.match(unmatched, /<a href="https:\/\/example.com">价格 \$5<\/a> 后 \$/)
  assert.equal(count(unmatched, 'class="katex"'), 0)
})

/** Text inside `<pre><code …>…</code></pre>`. */
function firstCodeBlock(html) {
  const match = /<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/.exec(html)
  return match === null ? null : match[1]
}

/** Every `data-kind` value, in document order. */
function calloutKinds(html) {
  return [...html.matchAll(/<div class="callout"[^>]*data-kind="([^"]+)"/g)].map((match) => match[1])
}

// ---------------------------------------------------------------------------
// 1. The real Markdown fixture
// ---------------------------------------------------------------------------

test('fixture 里的标题变成 h1 / h2', () => {
  const html = renderMarkdown(markdownDemo)
  assert.match(html, /<h1>这是大标题!<\/h1>/, '第一行标题没有变成 h1')
  assert.match(html, /<h2>这是小标题/, '第二行标题没有变成 h2')

  // `>>###也不行啊` has no space after `###`, so CommonMark says it is a
  // paragraph, and Obsidian agrees. Asserting its absence keeps us from
  // "improving" headings into something the user's editor would not show.
  assert.match(html, /###也不行啊/, '### 后面没有空格时不该变成标题')
  assert.doesNotMatch(html, /<h3>/, '没有空格的 ### 不应生成 h3')
})

test('fixture 里的围栏代码块保留语言标签、缩进与空行', () => {
  const html = renderMarkdown(markdownDemo)
  assert.match(html, /<pre><code class="language-python">/, '围栏代码块的 language class 丢了')

  const code = firstCodeBlock(html)
  assert.notEqual(code, null, '没有渲染出代码块')
  assert.equal(
    code,
    "print('这是代码块,虽然不能用,但是可以展示就足够了')\n"
      + "print('想要能运行的需要插件')\n"
      + "print('需要在阅览模式下run')\n",
    '代码块内容被改写了（换行会被 &quot; 之外的实体替换，这里比对的是解码前的原文）',
  )

  // The fixture's own code block is flush left. Indentation and blank lines are
  // covered by this probe, which is the shape that actually breaks if a
  // renderer re-indents a fence.
  const source = '```js\nfunction f() {\n  const x = 1\n\n  return x\n}\n```\n'
  const indented = firstCodeBlock(renderMarkdown(source))
  assert.equal(indented, 'function f() {\n  const x = 1\n\n  return x\n}\n',
    '代码块里的缩进或空行被吃掉了')

  // Inside a fence nothing is math: `$x$` must stay literal. (Single quotes on
  // purpose: markdown-it escapes `"` as `&quot;` inside code, which is correct
  // HTML and would make this assertion about escaping rather than about math.)
  const withDollar = firstCodeBlock(renderMarkdown('```\nconst a = \'$x$\'\n```\n'))
  assert.equal(withDollar, "const a = '$x$'\n", '代码块里的 $…$ 被当成公式了')
})

test('fixture 里的粗体、斜体与三连星', () => {
  const html = renderMarkdown(markdownDemo)
  assert.match(html, /<strong>加粗<\/strong>/, '两个星号没有变粗体')
  assert.match(html, /<em>斜体<\/em>/, '一个星号没有变斜体')
  assert.match(html, /<em><strong>全都要就要三个✳️了<\/strong><\/em>/, '三个星号没有变成粗+斜')

  // The fixture writes a single backtick that is never closed ("三个`"), so
  // CommonMark says it is literal text. Binding that keeps us honest about the
  // fixture: inline code is covered by the synthetic probe below, not here.
  assert.ok(html.includes('代码展示可以使用三个`'), '没闭合的反引号不该变成 code')
  assert.equal(count(html, '<code>'), 0, '夹具里没有合法的行内 code，出现了说明反引号规则被放宽了')
})

test('fixture 里的列表：连写的 -,*,+ 各成一个 ul，`1. 排列` 是 ol', () => {
  const html = renderMarkdown(markdownDemo)
  assert.ok(count(html, '<ul>') >= 3, '-,*,+ 三种列表标记没有被识别成列表')
  assert.ok(count(html, '<ol>') >= 1, '有序列表没有被识别')
  assert.match(html, /<li>排列/, '有序列表项内容丢了')
  // `1.可以` has no space, so it stays a paragraph — the same rule as `###也不行啊`.
  assert.match(html, /<p>1\.可以<\/p>/, '没有空格的 1. 不该变成列表')
})

test('fixture 里的引用与 callout：14 个 callout，kind 全部归一成小写', () => {
  const html = renderMarkdown(markdownDemo)

  // A plain quote (no `[!kind]`) must stay a blockquote, not become a callout.
  assert.ok(count(html, '<blockquote>') >= 1, '普通引用没有渲染成 blockquote')

  assert.deepEqual(
    calloutKinds(html),
    ['example', 'info', 'note', 'tip', 'todo', 'success', 'question', 'warning', 'summary', 'quote', 'bug', 'danger', 'failure', 'success'],
    'callout 的数量/顺序/kind 与夹具不一致（`[! success]` 带空格、`[!NOTE]` 大写都必须认得）',
  )
  // No `[!…]` text may survive as literal text inside a rendered callout.
  assert.doesNotMatch(html, /\[!example\]/, 'callout 头没有被消费掉，还在正文里')
  assert.doesNotMatch(html, /\[! success\]/, '带空格的 callout 头没有被消费掉')
})

test('fixture 里的 [[…]] 变成 wiki-link，锚点保留在 data-wiki', () => {
  const html = renderMarkdown(markdownDemo)

  assert.match(html, /<a class="wiki-link" data-wiki="大嘴鸟画">大嘴鸟画<\/a>/, '简单 wiki 链接不对')
  assert.match(
    html,
    /<a class="wiki-link" data-wiki="latex 学习">latex 学习<\/a>/,
    '带空格的 wiki 目标被截断了',
  )
  assert.match(
    html,
    /<a class="wiki-link" data-wiki="link的那些东西#\^3d61ab">/,
    '块引用锚点 #^… 没有保留在 data-wiki 里',
  )

  // `[[]]` — the fixture contains it verbatim. An empty target is not a link.
  assert.ok(html.includes('[[]]'), '空 [[]] 不该变成链接')
})

test('fixture 里的分隔线：***、---、___ 都变成 hr', () => {
  const html = renderMarkdown(markdownDemo)
  assert.ok(count(html, '<hr>') >= 4, '三种分隔线没有全部识别')
})

test('fixture 里的链接：行内链接与自动链接', () => {
  const html = renderMarkdown(markdownDemo)
  assert.match(html, /<a href="https:\/\/markdown\.com\.cn">Markdown语法<\/a>/, '行内链接不对')
  assert.match(html, /<a href="https:\/\/markdown\.com\.cn">https:\/\/markdown\.com\.cn<\/a>/, '尖括号自动链接不对')
})

// ---------------------------------------------------------------------------
// 2. The real LaTeX fixture
// ---------------------------------------------------------------------------

test('fixture 里的所有公式都真的被 KaTeX 渲染了（没有一条掉进 data-error）', () => {
  const html = renderMarkdown(latexDemo)

  assert.ok(count(html, 'class="katex"') >= 10, '公式没有被渲染成 KaTeX 结构')
  assert.match(html, /class="katex-mathml"/, '缺少 MathML 那一半结构')
  assert.match(html, /<annotation encoding="application\/x-tex">/, '缺少 KaTeX 的原文标注')

  // These five are chosen because each one exercises a different KaTeX path:
  // a fraction, a cancelled fraction, a sqrt whose group is unbalanced in the
  // source, a sum with sub/superscripts, and a boxed matrix result.
  for (const latex of [
    '\\frac{1}{n+1}',
    '\\cancel{\\frac{1}{2}}',
    '\\sqrt{(x(t)}',
    'L_2 loss = \\sum_{}^{}|num_{real} - num_{predict}|^2',
    '\\boxed{P(15,-7,-7)}',
  ]) {
    assert.ok(html.includes(latex), `公式原文没有进入 KaTeX 输出：${latex}`)
  }

  assert.equal(count(html, 'data-error="latex"'), 0,
    '夹具里的公式全部是合法 LaTeX，不该有任何一条报错（若真报错，说明 KaTeX 选项被改坏了）')
})

test('fixture 里的 $$…$$ 是 display 模式，行间公式在列表里也能撑开', () => {
  const html = renderMarkdown(latexDemo)
  assert.ok(count(html, 'katex-display') >= 5, '$$…$$ 没有被当成 display 公式')
  assert.ok(count(html, 'class="math-block"') >= 1, '独占一段的 $$…$$ 没有包成块')
  // `\begin{pmatrix}` only exists inside the fixture's list-nested display math.
  assert.ok(html.includes('mtable') || html.includes('mord'), '矩阵公式没有渲染出结构')
})

// ---------------------------------------------------------------------------
// 3. Security — the test that must never be deleted
// ---------------------------------------------------------------------------

test('裸 HTML 一律转义：把 <script> 写进真实夹具也一样', () => {
  const poisoned = markdownDemo + '\n<script>alert(1)</script>\n<img src=x onerror=alert(2)>\n'
  const html = renderMarkdown(poisoned)

  assert.equal(/<script/i.test(html), false, '<script> 变成了真的标签')
  assert.equal(/<img[^>]*onerror/i.test(html), false, '<img onerror> 变成了真的标签')
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), '被转义的脚本文本丢了')
  assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'), '被转义的 img 文本丢了')
})

test('HTML 注释与事件属性也不会漏成标签', () => {
  const html = renderMarkdown('<!-- note -->\n\n<div onclick="x()">hi</div>')
  assert.equal(/<!--/.test(html), false, 'HTML 注释没有被转义')
  assert.equal(/<div onclick/i.test(html), false, '带事件属性的 div 变成了标签')
})

// ---------------------------------------------------------------------------
// 4. Synthetic probes for syntax the fixtures do not contain
// ---------------------------------------------------------------------------

test('表格、引用、分隔线、行内 code：基础语法一次过', () => {
  const html = renderMarkdown('| a | b |\n| --- | --- |\n| 1 | 2 |\n\n> 引用\n\n---\n\n`x`\n')
  assert.match(html, /<table>/, '表格没有渲染')
  assert.match(html, /<th>a<\/th>/, '表头不对')
  assert.match(html, /<td>1<\/td>/, '单元格不对')
  assert.match(html, /<blockquote>[\s\S]*引用[\s\S]*<\/blockquote>/, '引用没有渲染')
  assert.match(html, /<hr>/, '分隔线没有渲染')
  assert.match(html, /<code>x<\/code>/, '行内 code 没有渲染')
})

test('\\(…\\) 与 \\[…\\] 也认，并且 \\[…\\] 是 display', () => {
  const inline = renderMarkdown('行内 \\(a+b\\) 结束')
  assert.match(inline, /class="katex"/, '圆括号定界符没有渲染成公式')
  assert.ok(inline.includes('a+b'), '圆括号里的公式原文丢了')

  const display = renderMarkdown('\\[\na^2+b^2\n\\]')
  assert.match(display, /class="math-block"/, '方括号定界符没有渲染成块级公式')
  assert.match(display, /katex-display/, '方括号定界符没有走 display 模式')
})

test('公式解析失败不静默：原样输出 + data-error="latex"', () => {
  const inline = renderMarkdown('这里是 $\\notacommand{x}$ 结束')
  assert.match(inline, /data-error="latex"/, '坏公式没有标记 data-error')
  assert.ok(inline.includes('$\\notacommand{x}$'), '坏公式的原文被吞掉了')
  assert.equal(count(inline, 'class="katex"'), 0, '坏公式不该输出半个 KaTeX 结构')
  assert.match(inline, /结束/, '坏公式后面的正文被吞掉了')

  const block = renderMarkdown('$$\n\\notacommand{x}\n$$')
  assert.match(block, /data-error="latex"/, '坏块级公式没有标记 data-error')
  assert.ok(block.includes('\\notacommand{x}'), '坏块级公式的原文被吞掉了')
})

test('公式的失败标记可以被样式区分，且相邻内容不受影响', () => {
  const html = renderMarkdown('前 $\\notacommand{x}$ 中 $a$ 后')
  assert.equal(count(html, 'data-error="latex"'), 1, '只有坏掉的那一条该被标记')
  assert.ok(count(html, 'class="katex"') >= 1, '同一行里好的公式也必须照常渲染')
  assert.match(html, /<span class="math-error"[^>]*data-error="latex">/, '坏公式缺少可样式化的 class')
})

test('wiki-link 的显示文字：[[目标|显示文字]] 与 data-wiki 分开', () => {
  const html = renderMarkdown('参见 [[note#标题|显示文字]] 与 [[裸目标]]')
  assert.match(html, /<a class="wiki-link" data-wiki="note#标题">显示文字<\/a>/, '带别名的 wiki 链接不对')
  assert.match(html, /<a class="wiki-link" data-wiki="裸目标">裸目标<\/a>/, '裸 wiki 链接的显示文字不对')
})

test('callout：标题、大小写、折叠标记与嵌套内容', () => {
  const html = renderMarkdown('> [!note] 这是标题\n> 正文\n\n> [!warning]- 折叠的\n> 小心\n\n> [!tip]\n> - a\n> - b')
  assert.match(html, /<div class="callout" data-kind="note">/, 'note callout 没有生成')
  assert.match(html, /<p class="callout-title">这是标题<\/p>/, 'callout 标题没有生成')
  assert.match(html, /<div class="callout" data-kind="warning" data-fold="closed">/, '折叠标记没有记录')
  assert.match(html, /data-kind="tip"><p class="callout-title">折叠的|data-kind="tip">/, 'tip callout 没有生成')
  assert.match(html, /<li>a<\/li>/, 'callout 里的列表没有被解析')
  assert.equal(/\[!note\]/.test(html), false, 'callout 头残留成正文')
})

test('callout 的正文里可以再有 callout（重排后行号不会串）', () => {
  const html = renderMarkdown('> [!note] 外层\n> 外层正文\n> > [!tip] 内层\n> > 内层正文')
  assert.match(html, /data-kind="note"/, '外层 callout 没有生成')
  assert.match(html, /data-kind="tip"/, '嵌套的 callout 没有生成')
  assert.match(html, /内层正文/, '嵌套 callout 的正文丢了')
})

// ---------------------------------------------------------------------------
// 5. Contract: it is a pure function, and the bundle is offline
// ---------------------------------------------------------------------------

test('纯函数：同样输入同样输出，null 渲染成空串', () => {
  const source = '# t\n\n$x$\n\n[[a]]'
  assert.equal(renderMarkdown(source), renderMarkdown(source), '两次调用结果不同：模块里藏了状态')
  assert.equal(renderMarkdown(''), '', '空输入不该产出内容')
  assert.equal(renderMarkdown(null), '', 'null 应当渲染成空串')
  assert.equal(renderMarkdown(undefined), '', 'undefined 应当渲染成空串')
  assert.match(renderMarkdown('没有语法的一段话'), /^<p>没有语法的一段话<\/p>\n$/, '纯文本段落被改写了')
})

test('依赖是 vendored 的，不从 CDN 取（离线）', () => {
  const source = fs.readFileSync(RENDER_PATH, 'utf8')
  assert.equal(/from\s+['"]https?:\/\//.test(source), false, 'render.js 从网络地址 import 了模块')
  assert.match(source, /\.\/vendor\/markdown-it\.esm\.min\.mjs/, 'render.js 没有引用 vendored 的 markdown-it')
  assert.match(source, /\.\/vendor\/katex\.min\.mjs/, 'render.js 没有引用 vendored 的 katex')
  for (const file of ['markdown-it.esm.min.mjs', 'katex.min.mjs', 'katex.min.css']) {
    const vendorFile = path.join(HERE, '..', 'web', 'vendor', file)
    assert.ok(fs.existsSync(vendorFile), `缺少 vendored 文件：web/vendor/${file}`)
  }
})
