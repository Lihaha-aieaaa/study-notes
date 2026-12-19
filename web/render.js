/**
 * Note body → HTML, as one pure function. No DOM, no globals, no I/O: the same
 * call on Node and in the browser returns the same string.
 *
 * The note body is the user's own Obsidian-flavoured Markdown, so the syntax we
 * accept is whatever Obsidian accepts — including the parts plain CommonMark
 * refuses (wiki links, callouts, `\( \)` math).
 *
 * ## What this module renders
 *
 * | 输入 | 输出 |
 * |---|---|
 * | 标题 / 粗斜体 / 行内 code / 围栏代码 / 列表 / 引用 / 表格 / 链接 / 分隔线 | 对应的标准 HTML |
 * | `$…$`、`\(…\)` | `<span class="katex">…` (KaTeX 的行内结构) |
 * | `$$…$$`、`\[…\]` | 同上，display 模式（`class="katex-display"`） |
 * | `[[note]]`、`[[note#标题\|显示文字]]` | `<a class="wiki-link" data-wiki="…">显示文字</a>` |
 * | `> [!note] 标题` + 后续 `>` 行 | `<div class="callout" data-kind="note">` |
 *
 * ## Two rules that are not negotiable
 *
 * 1. **HTML from the user is never live.** The parser runs with `html: false`,
 *    so a `<script>` in a note is escaped text, not a tag. This module does
 *    produce `class`/`data-*` attributes of its own, but it never copies user
 *    markup through.
 * 2. **A formula that cannot be parsed is shown, not swallowed.** KaTeX throws
 *    on real syntax errors; we catch it and emit the original `$…$` text with
 *    `data-error="latex"`, so the user sees their typo instead of a blank gap.
 *
 * ## What this module deliberately does not do
 *
 * - `![[embed]]` / `![](...)` images are **not fetched or inlined** — an embed
 *   is rendered as a wiki link, and a normal image keeps its `<img>` tag with
 *   however the note wrote the path. Resolving those paths belongs to the asset
 *   layer, not to a pure string function.
 * - Obsidian's task list `- [ ]`, highlight `==x==`, `^sup^`, YAML frontmatter,
 *   footnotes `[^1]`, and Mermaid blocks are not special-cased: they fall
 *   through to plain Markdown (task list becomes a normal list item, `==x==`
 *   stays literal text).
 * - A callout's `+`/`-` fold marker is recorded as `data-fold="open|closed"` but
 *   no interactivity is implemented — that is the page's job.
 * - A callout title is rendered as **inline** Markdown but must stay on the
 *   header line; a multi-line title is not supported (Obsidian does not either).
 *
 * KaTeX's CSS and fonts are vendored next to this file; whoever mounts the
 * returned HTML must link `web/vendor/katex.min.css` once, otherwise the math
 * is structurally correct but sets in fallback fonts.
 *
 * @module study-notes/web/render
 */

import MarkdownIt from './vendor/markdown-it.esm.min.mjs'
import katex from './vendor/katex.min.mjs'

/** Delimiters we recognise, and whether they mean inline or display math. */
const MATH_DELIMITERS = Object.freeze({
  '$': { closer: '$', display: false, multiline: false },
  '$$': { closer: '$$', display: true, multiline: true },
  '\\(': { closer: '\\)', display: false, multiline: false },
  '\\[': { closer: '\\]', display: true, multiline: true },
})

/** KaTeX options. `strict: 'ignore'` downgrades Unicode/font warnings (the user
 * writes `↑`, `成绩`, `·` and we do not want a console storm), while real
 * syntax errors still throw — which is exactly what we catch below. */
const KATEX_OPTIONS = Object.freeze({ throwOnError: true, strict: 'ignore', trust: false })

/** Callout header: `[!kind]`, `[! kind]`, optional `+`/`-` fold, then a title. */
const CALLOUT_HEADER = /^\[!\s*([A-Za-z][\w-]*)\s*\]([+-]?)\s*(.*)$/

/**
 * The parser. Built once: creating a MarkdownIt per call would be pure waste,
 * and the custom rules below are stateless, so sharing it cannot leak state
 * between calls (`renderMarkdown(x)` twice returns the same string).
 *
 * `html: false` is the security boundary — see the module comment.
 * `breaks: true` matches Obsidian's reading view: a single newline inside a
 * paragraph is a line break, which is how the user actually writes notes.
 */
const md = new MarkdownIt({ html: false, breaks: true, linkify: false, typographer: false })

/** Escape text for HTML text nodes and quoted attribute values. */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      default: return '&#39;'
    }
  })
}

/**
 * Render one formula, or report why it could not be rendered.
 *
 * Never throws: rule 2 of the module comment lives here.
 *
 * @param {string} latex Source between the delimiters, delimiters excluded.
 * @param {boolean} displayMode
 * @returns {{ ok: true, html: string } | { ok: false, message: string }}
 */
function renderMath(latex, displayMode) {
  try {
    return { ok: true, html: katex.renderToString(latex, { ...KATEX_OPTIONS, displayMode }) }
  } catch (error) {
    return { ok: false, message: String(error?.message ?? error) }
  }
}

/**
 * A failed formula: the original source, visible, tagged so CSS can mark it.
 *
 * The KaTeX message goes into `title` rather than into the DOM text: a student
 * should see their own `$…$` typo, not "Undefined control sequence".
 *
 * @param {string} rawText Exactly what the note said, delimiters included.
 * @param {boolean} displayMode
 * @param {string} [message] Why KaTeX refused it.
 * @returns {string}
 */
function mathFallback(rawText, displayMode, message) {
  const extra = displayMode ? ' data-display="true"' : ''
  const detail = message ? ' title="KaTeX: ' + escapeHtml(message) + '"' : ''
  return '<span class="math-error"' + extra + detail + ' data-error="latex">'
    + escapeHtml(rawText) + '</span>'
}

/**
 * Find the closing delimiter, skipping escaped ones.
 *
 * @param {string} src
 * @param {number} from
 * @param {string} closer
 * @param {boolean} allowNewline
 * @returns {number} Index of the closer, or -1.
 */
function findClosing(src, from, closer, allowNewline) {
  let index = from
  while (index < src.length) {
    index = src.indexOf(closer, index)
    if (index < 0) return -1
    // An escaped delimiter (`\$`) belongs to the formula's text, not its end.
    let slashes = 0
    for (let before = index - 1; before >= 0 && src[before] === '\\'; before--) slashes++
    if (slashes % 2 === 0) {
      // A lone `$` must not be half of a `$$` run; otherwise `$$a$$` would end
      // after the second dollar and leave a stray one behind.
      const runsIntoDollar = closer === '$' && (src[index - 1] === '$' || src[index + 1] === '$')
      if (!runsIntoDollar) {
        if (!allowNewline && src.slice(from, index).includes('\n')) return -1
        return index
      }
    }
    index += closer.length
  }
  return -1
}

/**
 * Inline rule: `$…$`, `$$…$$`, `\(…\)`, `\[…\]` inside a paragraph.
 *
 * The `$$` form is handled here as well as by the block rule, because Obsidian
 * notes routinely put a display formula on the lines directly under a list item
 * with no blank line — that is one paragraph by CommonMark, so no block rule
 * ever gets a chance at it.
 *
 * @type {import('markdown-it').RuleInline}
 */
function mathInline(state, silent) {
  const start = state.pos
  const src = state.src
  const first = src.charCodeAt(start)

  let opener = null
  if (first === 0x24 /* $ */) {
    opener = src.charCodeAt(start + 1) === 0x24 /* $ */ ? '$$' : '$'
  } else if (first === 0x5c /* \ */) {
    const next = src[start + 1]
    if (next === '(') opener = '\\('
    else if (next === '[') opener = '\\['
  }
  if (opener === null) return false

  const spec = MATH_DELIMITERS[opener]
  const contentStart = start + opener.length
  const closeIndex = findClosing(src, contentStart, spec.closer, spec.multiline)
  if (closeIndex < 0) return false

  const latex = src.slice(contentStart, closeIndex)
  if (latex.trim() === '') return false
  // `$5 and $6` is money, not math: no whitespace may sit directly inside the
  // delimiters. (KaTeX would happily render "5 and" and eat the sentence.)
  if (!spec.display && (latex !== latex.trim())) return false
  if (!spec.multiline && latex.includes('\n')) return false

  const end = closeIndex + spec.closer.length
  if (end > state.posMax) return false
  if (!silent) {
    const token = state.push('math_inline', 'math', 0)
    token.content = latex
    token.meta = { display: spec.display, raw: src.slice(start, end) }
  }
  state.pos = end // markdown-it's lookahead must advance even in silent mode.
  return true
}

/**
 * Block rule: a `$$` or `\[` formula that starts its own block.
 *
 * Accepts both shapes the user writes:
 * - closed on the same line (`$$a$$`),
 * - opened on its own line and closed on a later one (the usual case).
 *
 * When it does not find a closer it returns `false` instead of consuming the
 * rest of the document — the paragraph and inline rules then decide, which is
 * how an unterminated `$$` degrades to visible text rather than to a swallowed
 * tail.
 *
 * @type {import('markdown-it').RuleBlock}
 */
function mathBlock(state, startLine, endLine, silent) {
  const lineStart = state.bMarks[startLine] + state.tShift[startLine]
  const lineEnd = state.eMarks[startLine]
  const head = state.src.slice(lineStart, lineEnd)

  let opener = null
  if (head.startsWith('$$')) opener = '$$'
  else if (head.startsWith('\\[')) opener = '\\['
  if (opener === null) return false

  const closer = MATH_DELIMITERS[opener].closer
  const rest = head.slice(opener.length)

  let latex
  let nextLine
  let rawEnd
  const sameLineAt = rest.indexOf(closer)
  if (sameLineAt >= 0 && rest.slice(sameLineAt + closer.length).trim() === '') {
    // `$$a$$` — the whole formula lives on the opening line.
    latex = rest.slice(0, sameLineAt)
    nextLine = startLine + 1
    rawEnd = lineEnd
  } else {
    // Multi-line: everything up to the line that ends with the closer.
    const collected = [rest]
    let line = startLine + 1
    let closed = false
    for (; line < endLine; line += 1) {
      const from = state.bMarks[line] + state.tShift[line]
      const to = state.eMarks[line]
      const text = state.src.slice(from, to)
      const trimmed = text.trim()
      if (trimmed === closer) {
        closed = true
        rawEnd = to
        break
      }
      if (trimmed.endsWith(closer)) {
        collected.push(trimmed.slice(0, -closer.length))
        closed = true
        rawEnd = to
        break
      }
      collected.push(text)
    }
    if (!closed) return false
    latex = collected.join('\n')
    nextLine = line + 1
  }

  if (latex.trim() === '') return false
  if (silent) return true

  const token = state.push('math_block', 'math', 0)
  token.block = true
  token.content = latex
  token.map = [startLine, nextLine]
  token.meta = { display: true, raw: state.src.slice(lineStart, rawEnd) }
  state.line = nextLine
  return true
}

/**
 * Inline rule: `[[target]]` and `[[target#anchor|display text]]`.
 *
 * The target is **not** resolved — this module has no database, so it records
 * what the note said in `data-wiki` and lets the page decide whether the note
 * exists. `[[]]` (empty) stays literal text instead of becoming a link to
 * nowhere.
 *
 * @type {import('markdown-it').RuleInline}
 */
function wikiLink(state, silent) {
  const pos = state.pos
  const src = state.src
  // 嵌入写法从 `!` 起：`![[…]]`。在这里自己吃掉 `!`，省得它留在正文里。
  const embedAtBang = src.charCodeAt(pos) === 0x21 /* ! */ && src.charCodeAt(pos + 1) === 0x5b && src.charCodeAt(pos + 2) === 0x5b
  const start = embedAtBang ? pos + 1 : pos
  if (src.charCodeAt(start) !== 0x5b /* [ */ || src.charCodeAt(start + 1) !== 0x5b) return false

  const embed = embedAtBang
  if (!embed && state.linkLevel > 0) return false // Never emit nested anchors.
  const closeIndex = src.indexOf(']]', start + 2)
  if (closeIndex < 0 || closeIndex + 2 > state.posMax) return false
  const inner = src.slice(start + 2, closeIndex)
  if (inner.trim() === '' || inner.includes('\n') || inner.includes('[[')) return false

  const pipe = inner.indexOf('|')
  const target = (pipe >= 0 ? inner.slice(0, pipe) : inner).trim()
  const label = pipe >= 0 ? inner.slice(pipe + 1).trim() : ''
  if (target === '') return false

  if (!silent) {
    const token = state.push('wiki_link', 'a', 0)
    token.content = label === '' ? target : label
    token.meta = { target, embed }
  }
  state.pos = closeIndex + 2
  return true
}

// Record source spans using the actual inline rules. Nested rules retain their
// more specific spans (e.g. a math token inside an ordinary Markdown link).
function withInlineSpan(rule) {
  return (state, silent) => {
    const start = state.pos
    const firstToken = state.tokens.length
    const matched = rule(state, silent)
    if (matched && !silent) {
      for (let index = firstToken; index < state.tokens.length; index++) {
        const token = state.tokens[index]
        if (token.meta?.start === undefined) token.meta = { ...token.meta, start, end: state.pos }
      }
    }
    return matched
  }
}

md.inline.ruler.before('escape', 'math_inline', withInlineSpan(mathInline))
md.inline.ruler.before('escape', 'wiki_link', withInlineSpan(wikiLink))
for (const name of ['backticks', 'link', 'image']) {
  const { fn } = md.inline.ruler.__rules__.find(rule => rule.name === name)
  md.inline.ruler.at(name, withInlineSpan(fn))
}

// Keep the vendored table rule's alignment, nesting and termination behavior.
// Ruler has no named getter; capture this pinned rule before `at` replaces it.
const { fn: markdownTable, alt: tableAlternatives } = md.block.ruler.__rules__.find(rule => rule.name === 'table')
md.block.ruler.at('table', inlineAwareTable, { alt: tableAlternatives })
const TABLE_INLINE_TYPES = new Set(['math_inline', 'wiki_link', 'code_inline', 'link_open', 'image'])

function inlineAwareTable(state, startLine, endLine, silent) {
  // Avoid inline-scanning ordinary paragraphs: a table needs a delimiter row.
  if (startLine + 1 >= endLine) return false
  const divider = state.src.slice(state.bMarks[startLine + 1] + state.tShift[startLine + 1], state.eMarks[startLine + 1])
  if (!divider.includes('-') || !/^[\s|:-]+$/.test(divider)) return false

  const original = state.src
  const parts = []
  let copied = 0
  for (let line = startLine; line < endLine; line++) {
    if (state.sCount[line] < state.blkIndent) break
    const offset = state.bMarks[line] + state.tShift[line]
    const text = original.slice(offset, state.eMarks[line])
    if (text.trim() === '') break
    if (!text.includes('|')) continue
    const tokens = []
    // Use our actual inline rules, so escapes, code spans and delimiter validity
    // agree with the final rendering instead of maintaining another math regex.
    md.inline.parse(text, md, state.env, tokens)
    const chars = text.split('') // UTF-16 offsets, matching markdown-it's state.pos.
    let changed = false
    for (const token of tokens) {
      if (!TABLE_INLINE_TYPES.has(token.type)) continue
      for (let index = token.meta.start; index < token.meta.end; index++) {
        // Preserve TeX's \| (norm), but let the native table splitter continue
        // unescaping the established \| notation in code/links/wiki aliases.
        if (text[index] === '|' && (token.type === 'math_inline' || text[index - 1] !== '\\')) {
          chars[index] = '\u0000'
          changed = true
        }
      }
    }
    if (changed) {
      parts.push(original.slice(copied, offset), chars.join(''))
      copied = offset + text.length
    }
  }
  if (parts.length === 0) return markdownTable(state, startLine, endLine, silent)

  // Core normalization already replaced input NULs with U+FFFD. This marker
  // cannot collide with user text, and one code unit preserves every line map.
  state.src = parts.join('') + original.slice(copied)
  const firstToken = state.tokens.length
  try {
    return markdownTable(state, startLine, endLine, silent)
  } finally {
    state.src = original
    // Restore BEFORE core inline parsing (including KaTeX and error fallback).
    for (let index = firstToken; index < state.tokens.length; index++) {
      state.tokens[index].content = state.tokens[index].content.replaceAll('\u0000', '|')
    }
  }
}

md.block.ruler.before('fence', 'math_block', mathBlock, {
  alt: ['paragraph', 'reference', 'blockquote', 'list'],
})

md.renderer.rules.math_inline = (tokens, index) => {
  const token = tokens[index]
  const display = token.meta?.display === true
  const result = renderMath(token.content, display)
  if (!result.ok) return mathFallback(token.meta?.raw ?? token.content, display, result.message)
  // KaTeX's own display output is already `<span class="katex-display">`.
  return result.html
}

md.renderer.rules.math_block = (tokens, index) => {
  const token = tokens[index]
  const result = renderMath(token.content, true)
  if (!result.ok) {
    return '<div class="math-block math-error" data-error="latex"'
      + (result.message ? ' title="KaTeX: ' + escapeHtml(result.message) + '"' : '') + '>'
      + escapeHtml(token.meta?.raw ?? token.content) + '</div>'
  }
  return '<div class="math-block">' + result.html + '</div>'
}

// The callout's own wrappers. Registered explicitly (rather than reusing
// `html_block`) so a token walk can never mistake our markup for the user's.
for (const type of ['callout_open', 'callout_title', 'callout_close']) {
  md.renderer.rules[type] = (tokens, index) => tokens[index].content
}

/**
 * 图片名判定：只有带图片扩展名的才算图片；其余 `![[…]]` 按「嵌入的笔记」处理
 * （仍然可点，并标一个「嵌入」说明，不假装是图）。
 */
const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp)$/i

md.renderer.rules.wiki_link = (tokens, index) => {
  const token = tokens[index]
  const target = token.meta?.target ?? token.content
  const embed = token.meta?.embed === true
  if (embed && IMAGE_RE.test(target)) {
    // 只把文件名交给页面；路径由页面按 material 拼，渲染层不拼路径。
    return '<img class="wiki-image" data-embed-image="' + escapeHtml(target) + '" alt="' + escapeHtml(target) + '">'
  }
  const mark = embed ? '<span class="wiki-embed-mark" aria-hidden="true">嵌入</span>' : ''
  return '<a class="wiki-link' + (embed ? ' wiki-embed' : '') + '" data-wiki="' + escapeHtml(target) + '"'
    + (embed ? ' data-embed="true"' : '') + '>' + escapeHtml(token.content) + '</a>' + mark
}

/**
 * One token carrying HTML this module generated itself.
 *
 * `nesting` is filled in honestly (+1 / 0 / -1) even though the renderer rules
 * ignore it, so a later token walk that pairs opens with closes still counts
 * correctly.
 */
function rawHtmlToken(type, html, map, nesting = 0) {
  return {
    type,
    tag: '',
    attrs: null,
    map: map ?? null,
    nesting,
    level: 0,
    children: null,
    content: html,
    markup: '',
    info: '',
    meta: {},
    block: true,
    hidden: false,
  }
}

/** Remove up to `count` blockquote markers, e.g. `> > text` at depth 2. */
function stripQuoteMarkers(line, count) {
  let text = line
  for (let level = 0; level < count; level += 1) {
    const stripped = text.replace(/^\s*>(?: |$)/, '')
    if (stripped === text) break
    text = stripped
  }
  return text
}

/**
 * Turn `> [!kind] title` blockquotes into callouts.
 *
 * Runs as a core rule *after* inline parsing, but it does not edit the parsed
 * children: rewriting child tokens of a paragraph that the header line shares
 * with body text is where hand-rolled Markdown renderers go wrong. Instead the
 * body lines are re-parsed on their own (line maps are shifted back onto the
 * original document), so a callout body can contain anything — lists, tables,
 * code, even a nested callout.
 *
 * @param {import('markdown-it').StateCore} state
 */
function obsidianCallouts(state) {
  const tokens = state.tokens
  if (!tokens.some((token) => token.type === 'blockquote_open')) return

  const lines = state.src.split('\n')
  const output = []
  let index = 0
  /** How many blockquotes are open around the token we are looking at. */
  let quoteDepth = 0

  while (index < tokens.length) {
    const token = tokens[index]

    if (token.type === 'blockquote_close') {
      quoteDepth = Math.max(0, quoteDepth - 1)
      output.push(token)
      index += 1
      continue
    }

    if (token.type !== 'blockquote_open' || !token.map) {
      output.push(token)
      index += 1
      continue
    }

    // The header must be the blockquote's first line; anything else is a quote.
    const headerLine = stripQuoteMarkers(lines[token.map[0]] ?? '', quoteDepth + 1)
    const header = CALLOUT_HEADER.exec(headerLine.trim())
    if (header === null) {
      quoteDepth += 1
      output.push(token)
      index += 1
      continue
    }

    const closeIndex = findBlockquoteClose(tokens, index)
    if (closeIndex < 0) {
      quoteDepth += 1
      output.push(token)
      index += 1
      continue
    }

    const kind = header[1].toLowerCase()
    const fold = header[2] === '-' ? 'closed' : header[2] === '+' ? 'open' : null
    const title = header[3].trim()

    const attributes = [`class="callout"`, `data-kind="${escapeHtml(kind)}"`]
    if (fold) attributes.push(`data-fold="${fold}"`)
    output.push(rawHtmlToken('callout_open', `<div ${attributes.join(' ')}>`, [token.map[0], token.map[0] + 1], 1))

    if (title !== '') {
      output.push(rawHtmlToken('callout_title', `<p class="callout-title">${state.md.renderInline(title)}</p>`))
    }

    // Body: every line of the blockquote below the header, one `>` level removed.
    const bodyLines = []
    for (let line = token.map[0] + 1; line < token.map[1]; line += 1) {
      bodyLines.push(stripQuoteMarkers(lines[line] ?? '', quoteDepth + 1))
    }
    const body = bodyLines.join('\n')
    if (body.trim() !== '') {
      const parsed = state.md.parse(body, {})
      for (const child of parsed) {
        if (child.map) child.map = [child.map[0] + token.map[0] + 1, child.map[1] + token.map[0] + 1]
        output.push(child)
      }
    }

    output.push(rawHtmlToken('callout_close', '</div>', [token.map[1] - 1, token.map[1]], -1))
    index = closeIndex + 1
  }

  state.tokens = output
}

/**
 * Index of the `blockquote_close` that matches the `blockquote_open` at `openIndex`.
 *
 * @param {Array<{ type: string }>} tokens
 * @param {number} openIndex
 * @returns {number} -1 when unbalanced.
 */
function findBlockquoteClose(tokens, openIndex) {
  let depth = 0
  for (let index = openIndex; index < tokens.length; index += 1) {
    if (tokens[index].type === 'blockquote_open') depth += 1
    else if (tokens[index].type === 'blockquote_close') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

md.core.ruler.push('obsidian_callouts', obsidianCallouts)

/**
 * Render a note body to HTML.
 *
 * Pure: no DOM, no network, no module state changes. Non-strings are coerced
 * (`null`/`undefined` render as an empty string) so a caller cannot crash the
 * reading page with a half-loaded note.
 *
 * @param {string} markdown The note body, exactly as stored.
 * @returns {string} HTML. Safe to assign to `innerHTML` in the caller.
 */
/**
 * 单独渲染一条公式，给编辑器的行内装饰用（C16 方案 B）。
 *
 * 为什么不复用 renderMarkdown：装饰层只需要「一段 LaTeX → 一个 <span>/<div>」，
 * 走整篇 Markdown 渲染会多出 <p> 外壳与段落合并，塞进行内 widget 就变形了。
 *
 * @param {string} latex 公式源（不含 $ 定界符）
 * @param {boolean} [displayMode] true = 独立成行
 * @returns {{ ok: boolean, html?: string, message?: string }}
 */
export function renderMathHtml(latex, displayMode = false) {
  return renderMath(String(latex ?? ''), displayMode === true)
}

// Live Preview needs the source range of each table so it can reveal the
// original rows on edit. Keep this on the same parser as the note reader.
export function renderMarkdownTables(markdown, previous = []) {
  if (!markdown.includes('|')) return []
  const env = {}
  const tokens = md.parse(markdown, env)
  // Parse the whole document to respect fences, nesting and table boundaries.
  // Reuse only this editor's last render. Reference links depend on definitions
  // outside the table, so neither reuse nor retain a key in that case.
  const lines = env.references ? null : markdown.split(/\r\n?|\n/)
  const tables = []
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token.type !== 'table_open' || token.level !== 0) continue
    const [fromLine, toLine] = token.map
    let end = index + 1
    while (tokens[end].type !== 'table_close') end++
    const source = lines?.slice(fromLine, toLine).join('\n')
    const old = previous[tables.length]
    if (source && old?.source === source) {
      tables.push(old.fromLine === fromLine ? old : { ...old, fromLine, toLine })
    } else {
      const html = md.renderer.render(tokens.slice(index, end + 1), md.options, env)
      tables.push({ fromLine, toLine, source, html })
    }
    index = end
  }
  return tables
}

export function renderMarkdown(markdown) {
  if (markdown === null || markdown === undefined) return ''
  // 空行要“看得见”：Markdown 会把连续空行折叠成段落间距，用户敲的额外空行就消失了。
  // 做法：渲染前把「≥2 个连续空行」换成一个占位串，渲染后再把占位段落换成高度可控的
  // 间距元素。这样**不开 html:true**（安全边界不动），也不改用户的 Markdown 文本。
  const withGaps = String(markdown).replace(/\n{3,}/g, (match) => {
    const extra = Math.min(match.length - 2, 6) // 最多显示 6 行，防止恶意超长
    return `\n\n@@SN_BLANK_${extra}@@\n\n`
  })
  return md
    .render(withGaps)
    .replace(/<p>\s*@@SN_BLANK_(\d+)@@\s*<\/p>/g, (_whole, lines) => `<div class="sn-blank-gap" data-lines="${lines}" style="height:${Number(lines) * 1.8}em"></div>`)
}
