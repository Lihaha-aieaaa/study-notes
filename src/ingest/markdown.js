/**
 * Markdown extraction (`.md` / `.markdown`).
 *
 * Markdown is the fourth input format and the one the student writes notes in,
 * so the same rules as EPUB apply: it goes through the **reflow** path (one
 * "page" per chapter, `unit: 'chapter'`), figures become files under
 * `assets/<id>/`, and everything that cannot be recovered leaves a marker at its
 * original position instead of disappearing.
 *
 * What is deliberately **not** done here:
 *
 * - no Markdown → HTML rendering. The extractor produces text; the reader
 *   reflows text, and the note layer renders maths itself. A second renderer
 *   here would be a third presentation path to keep in sync (design doc §4.2).
 * - no rewriting of maths. `$x$` and `$$ … $$` are carried through byte for byte,
 *   because the note side (markdown-it + KaTeX) is where they become symbols.
 * - no paragraph merging inside fenced code blocks. A fence is copied line for
 *   line, indentation included; the reader's paragraph joiner is a *rendering*
 *   concern, not something this layer may pretend away.
 *
 * ## Structure
 *
 * `#` starts a chapter (one page), `##` / `###` are recorded as `sections` of
 * that chapter, anything deeper is kept as a heading line. A file with no
 * heading is **one chapter** — not an error, and not a fake hierarchy.
 *
 * ## Front matter
 *
 * A leading `---` block is parsed as plain `key: value` pairs. A block that does
 * not parse is ignored with one warning line; the body is still parsed, because
 * refusing the whole file over a stray `---` would lose the student's text.
 *
 * @module study-notes/ingest/markdown
 */

import fs from 'node:fs'
import path from 'node:path'

import { IMAGE_MARKER, countMarkers, visibleCharCount } from './placeholder-marks.js'

/** Media extensions we can serve as figures (same list as EPUB). */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])

/** `#` … `######`, up to three leading spaces (CommonMark allows exactly that). */
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/

/** Opening fence: ``` or ~~~ (three or more), with an optional info string. */
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*)$/

/** A line that is only `$$` — the delimiters of a display-maths block. */
const DISPLAY_MATH_LINE = /^ {0,3}\$\$[ \t]*$/

/** Inline image: `![alt](src "title")`, also `<src>` and an empty src. */
const INLINE_IMAGE = /!\[([^\]]*)\]\([ \t]*<?([^)>\s]*)>?(?:[ \t]+(?:["'(][^)]*["')]))?[ \t]*\)/g

/** CJK characters keep paragraphs readable when joining soft-wrapped lines. */
const CJK_EDGE = /[\u2E80-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/

/** `\r\n` / `\r` → `\n`, and drop a UTF-8 BOM. */
function normalizeNewlines(text) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
}

/**
 * Split a leading `---` front matter block from the body.
 *
 * @param {string} source
 * @param {string[]} warnings
 * @returns {{ body: string, frontmatter: Record<string, string>|null }}
 */
export function splitFrontmatter(source, warnings) {
  const lines = source.split('\n')
  if (lines.length === 0 || lines[0].trim() !== '---') return { body: source, frontmatter: null }
  let end = -1
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---' || lines[i].trim() === '...') { end = i; break }
  }
  if (end === -1) {
    warnings.push('markdown: frontmatter 没有结束的 --- 行，整段按正文处理')
    return { body: source, frontmatter: null }
  }
  const frontmatter = {}
  for (const [offset, line] of lines.slice(1, end).entries()) {
    if (line.trim() === '' || line.trim().startsWith('#')) continue
    const match = /^([A-Za-z_][\w.-]*)[ \t]*:[ \t]*(.*)$/.exec(line)
    if (match === null) {
      warnings.push(`markdown: frontmatter 第 ${offset + 2} 行不是 key: value，已忽略整段 frontmatter`)
      return { body: lines.slice(end + 1).join('\n'), frontmatter: null }
    }
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    frontmatter[match[1]] = value
  }
  return { body: lines.slice(end + 1).join('\n'), frontmatter }
}

/**
 * Split the body into blocks without interpreting inline syntax yet.
 *
 * @param {string} body
 * @param {string[]} warnings
 * @returns {object[]} Blocks: `paragraph` / `heading` / `code` / `math`.
 */
export function parseBlocks(body, warnings) {
  const blocks = []
  let paragraph = []
  let fence = null
  let displayMath = null
  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push({ kind: 'paragraph', lines: paragraph })
      paragraph = []
    }
  }
  for (const line of body.split('\n')) {
    if (fence !== null) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (closer !== null && closer[1][0] === fence.marker[0] && closer[1].length >= fence.marker.length) {
        blocks.push({ kind: 'code', lang: fence.lang, lines: fence.lines })
        fence = null
      } else {
        fence.lines.push(line)
      }
      continue
    }
    if (displayMath !== null) {
      if (DISPLAY_MATH_LINE.test(line)) {
        blocks.push({ kind: 'math', lines: displayMath })
        displayMath = null
      } else {
        displayMath.push(line)
      }
      continue
    }
    const opening = FENCE_OPEN.exec(line)
    if (opening !== null) {
      flush()
      fence = { marker: opening[1], lang: opening[2].trim(), lines: [] }
      continue
    }
    if (DISPLAY_MATH_LINE.test(line)) {
      flush()
      displayMath = []
      continue
    }
    const heading = HEADING.exec(line)
    if (heading !== null) {
      flush()
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2].trim() })
      continue
    }
    if (line.trim() === '') {
      flush()
      continue
    }
    paragraph.push(line)
  }
  if (fence !== null) {
    warnings.push('markdown: 代码围栏没有闭合，已把余下内容原样当作代码')
    blocks.push({ kind: 'code', lang: fence.lang, lines: fence.lines })
  }
  if (displayMath !== null) {
    warnings.push('markdown: $$ 公式块没有闭合，已把余下内容原样保留')
    blocks.push({ kind: 'math', lines: displayMath })
  }
  flush()
  return blocks
}

/**
 * Join the physical lines of one prose paragraph.
 *
 * Markdown soft-wraps are joined by a space in HTML; between two CJK characters
 * that space would be wrong (Chinese has no word spaces), so those boundaries
 * join with nothing. Nothing is dropped either way.
 *
 * @param {string[]} lines
 * @returns {string}
 */
export function joinParagraph(lines) {
  let out = ''
  for (const raw of lines) {
    const line = raw.replace(/[ \t]+/g, ' ').trim()
    if (line === '') continue
    if (out === '') { out = line; continue }
    const left = out.at(-1) ?? ''
    const right = line[0] ?? ''
    out += CJK_EDGE.test(left) && CJK_EDGE.test(right) ? line : ` ${line}`
  }
  return out
}

/**
 * Resolve one `![](src)` reference to bytes on disk.
 *
 * Only files **inside the material's own directory tree** are read: a note that
 * points at `../../.ssh/id_rsa.png` is not a figure, and silently reading the
 * disk on behalf of a document is not a behaviour this layer wants.
 *
 * @param {string} src
 * @param {string|null} baseDir Directory of the `.md` file.
 * @returns {{ ok: boolean, ext: string|null, data: Buffer|null, reason: string|null, resolved: string|null }}
 */
export function resolveImageSource(src, baseDir) {
  const raw = String(src ?? '').replace(/^<|>$/g, '')
  if (raw === '') return { ok: false, ext: null, data: null, reason: 'no-source', resolved: null }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw)) {
    return { ok: false, ext: null, data: null, reason: 'external-reference', resolved: null }
  }
  if (raw.startsWith('/')) return { ok: false, ext: null, data: null, reason: 'absolute-path', resolved: null }
  if (baseDir === null) return { ok: false, ext: null, data: null, reason: 'no-base-directory', resolved: null }

  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // A broken escape is not worth failing the whole document over.
  }
  const target = path.resolve(baseDir, decoded.split('#')[0])
  const relative = path.relative(baseDir, target)
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    return { ok: false, ext: null, data: null, reason: 'outside-material-directory', resolved: null }
  }
  const ext = path.extname(target).toLowerCase()
  if (!IMAGE_EXTENSIONS.has(ext)) {
    return { ok: false, ext: null, data: null, reason: `extension:${ext || 'none'}`, resolved: null }
  }
  let data
  try {
    data = fs.readFileSync(target)
  } catch {
    return { ok: false, ext: null, data: null, reason: 'missing-file', resolved: null }
  }
  return { ok: true, ext: ext.slice(1), data, reason: null, resolved: target }
}

/**
 * Expand `![](…)` in one paragraph's text, recording the figures it found.
 *
 * A resolved image leaves `[图]` at its position — the same marker the reader
 * splits on, so the figure shows exactly there. An unresolved one leaves
 * `[图: alt]`, which names the alt text (or the path) and says the file is
 * missing; it is never silently dropped.
 *
 * @param {string} text
 * @param {object} context `{ baseDir, warnings, images }`
 * @returns {string}
 */
function expandImages(text, context) {
  return text.replace(INLINE_IMAGE, (whole, alt, src) => {
    const resolved = resolveImageSource(src, context.baseDir)
    const label = `fig-${String(context.images.length + 1).padStart(3, '0')}`
    context.images.push({
      label,
      // Filled in once the chapter text is final — offsets index into that text.
      offset: -1,
      ok: resolved.ok,
      ext: resolved.ext,
      data: resolved.data,
      reason: resolved.reason,
      alt: String(alt ?? ''),
      src: String(src ?? ''),
    })
    if (resolved.ok) return IMAGE_MARKER
    const named = String(alt ?? '').trim() !== '' ? `[图: ${alt}]` : `[图: ${src || '无路径'}]`
    context.warnings.push(`markdown: 图 ${src || '(无路径)'} 解析不到（${resolved.reason ?? 'unknown'}），原位留了 ${named}`)
    return named
  })
}

/**
 * Extract a Markdown file into the same page shape EPUB produces.
 *
 * @param {Buffer} buffer File bytes.
 * @param {{ baseDir?: string|null }} [options] `baseDir` is the directory of the
 *   `.md` file, used to resolve relative image references.
 * @returns {{
 *   pages: object[],
 *   title: string|null,
 *   warnings: string[],
 *   frontmatter: Record<string, string>|null,
 * }}
 */
export function extractMarkdown(buffer, options = {}) {
  const warnings = []
  const baseDir = typeof options.baseDir === 'string' && options.baseDir !== '' ? path.resolve(options.baseDir) : null
  const source = normalizeNewlines(Buffer.from(buffer ?? Buffer.alloc(0)).toString('utf8'))
  if (source.trim() === '') warnings.push('markdown: 文件里没有可见内容')
  const { body, frontmatter } = splitFrontmatter(source, warnings)
  const blocks = parseBlocks(body, warnings)

  /** @type {object[]} */
  const chapters = []
  let current = { name: null, blocks: [] }
  for (const block of blocks) {
    if (block.kind === 'heading' && block.level === 1) {
      if (current.blocks.length > 0 || current.name !== null) chapters.push(current)
      current = { name: block.text, blocks: [block] }
      continue
    }
    current.blocks.push(block)
  }
  if (current.blocks.length > 0 || current.name !== null) chapters.push(current)
  if (chapters.length === 0) chapters.push({ name: null, blocks: [] })

  const pages = chapters.map((chapter, index) => {
    const context = { baseDir, warnings, images: [] }
    const sections = []
    const pieces = []
    for (const block of chapter.blocks) {
      if (block.kind === 'heading') {
        if (block.level === 1) continue // already the chapter name
        if (block.level <= 3) sections.push({ level: block.level, title: block.text })
        pieces.push(block.text)
        continue
      }
      if (block.kind === 'code') {
        // Verbatim: fences kept so the content is still recognisably code, lines
        // untouched (indentation included).
        const opener = `${block.lang === '' ? '```' : `\`\`\`${block.lang}`}`
        pieces.push([opener, ...block.lines, '```'].join('\n'))
        continue
      }
      if (block.kind === 'math') {
        pieces.push(['$$', ...block.lines, '$$'].join('\n'))
        continue
      }
      pieces.push(expandImages(joinParagraph(block.lines), context))
    }
    const text = pieces.filter((piece) => piece.trim() !== '').join('\n')
    // Only the images that left a `[图]` marker have a meaningful offset; the
    // ones that left `[图: alt]` keep -1 and stay in the list for diagnostics.
    let cursor = 0
    for (const image of context.images) {
      if (image.ok !== true) continue
      image.offset = text.indexOf(IMAGE_MARKER, cursor)
      cursor = image.offset < 0 ? cursor : image.offset + IMAGE_MARKER.length
    }
    return {
      index: index + 1,
      name: chapter.name ?? pickChapterName(text, index),
      href: null,
      sections,
      text,
      chars: visibleCharCount(text),
      placeholders: countMarkers(text),
      images: context.images,
    }
  })

  const firstHeading = blocks.find((block) => block.kind === 'heading' && block.level === 1)
  const title = (typeof frontmatter?.title === 'string' && frontmatter.title.trim() !== ''
    ? frontmatter.title.trim()
    : firstHeading?.text ?? null)
  return { pages, title, warnings, frontmatter: frontmatter ?? null }
}

/**
 * A chapter with no `#` heading: name it after its first line, else `第 N 章`.
 *
 * @param {string} text
 * @param {number} index Zero-based chapter index.
 * @returns {string}
 */
function pickChapterName(text, index) {
  for (const line of text.split('\n')) {
    if (line.trim() !== '') return line.trim().slice(0, 40)
  }
  return `第 ${index + 1} 章`
}
