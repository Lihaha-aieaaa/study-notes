/**
 * Text extraction from XML / XHTML / OOXML markup, shared by PPTX and EPUB.
 *
 * The rule from the design doc is enforced structurally: a formula and a figure
 * never disappear. A `<m:oMath>` or `<math>` subtree becomes `[公式]`, an
 * `<img>` / `<image>` (and an inline `<svg>`) becomes `[图]`, and both land at
 * the exact point in the output where the element sat.
 *
 * This is a flat tokenizer, not a DOM: these files are machine-generated and
 * well-formed, and a full XML parser would be a lot more code for the same
 * three facts (text runs, breaks, media).
 *
 * @module study-notes/ingest/markup
 */

import { IMAGE_MARKER, FORMULA_MARKER, visibleCharCount } from './placeholder-marks.js'

/** Named entities that actually appear in textbook markup. */
const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
  ldquo: '\u201c',
  rdquo: '\u201d',
  lsquo: '\u2018',
  rsquo: '\u2019',
  middot: '\u00b7',
  times: '\u00d7',
  divide: '\u00f7',
  deg: '\u00b0',
  plusmn: '\u00b1',
  permil: '\u2030',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
}

/**
 * Decode XML character references and the named entities above.
 *
 * @param {string} text
 * @returns {string}
 */
export function decodeEntities(text) {
  if (text.indexOf('&') === -1) return text
  return text.replace(/&(#x?[0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]*);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole
      return String.fromCodePoint(code)
    }
    return ENTITIES[body] ?? whole
  })
}

/**
 * Local tag name: namespace prefix dropped, lower-cased.
 *
 * @param {string} tag e.g. `a:t`, `m:oMath`
 * @returns {string}
 */
function localName(tag) {
  const colon = tag.lastIndexOf(':')
  return (colon === -1 ? tag : tag.slice(colon + 1)).toLowerCase()
}

/**
 * @typedef {object} FlowOptions
 * @property {string[]|null} [textTags] Tags whose text is kept; `null` = all text.
 * @property {string[]} [blockTags] Tags that end a line.
 * @property {string[]} [breakTags] Tags that are themselves a line break.
 * @property {string[]} [skipTags] Subtrees dropped entirely (scripts, styles).
 * @property {string[]} [formulaTags] Subtrees replaced by `[公式]`.
 * @property {string[]} [imageTags] Elements replaced by `[图]`, `src`-like
 *   attribute captured.
 * @property {boolean} [collapseSpace] Collapse whitespace runs (XHTML default).
 */

/**
 * @typedef {object} FlowResult
 * @property {string} text
 * @property {number} chars
 * @property {{ image: number, formula: number, unmapped: number }} placeholders
 * @property {{ src: string, offset: number, kind: string }[]} images
 */

/**
 * Extract text + placeholders from markup.
 *
 * @param {string} markup
 * @param {FlowOptions} [options]
 * @returns {FlowResult}
 */
export function extractFlow(markup, options = {}) {
  const textTags = options.textTags ?? null
  const blockTags = new Set((options.blockTags ?? []).map((tag) => tag.toLowerCase()))
  const breakTags = new Set((options.breakTags ?? []).map((tag) => tag.toLowerCase()))
  const skipTags = new Set((options.skipTags ?? ['script', 'style', 'head']).map((tag) => tag.toLowerCase()))
  const formulaTags = new Set((options.formulaTags ?? []).map((tag) => tag.toLowerCase()))
  const imageTags = new Set((options.imageTags ?? []).map((tag) => tag.toLowerCase()))
  const collapseSpace = options.collapseSpace !== false

  let text = ''
  const placeholders = { image: 0, formula: 0, unmapped: 0 }
  const images = []
  /** Open element whose text is captured (`<a:t>` mode). */
  let capture = null
  let captureDepth = 0
  /** Depth counter for a subtree we are skipping. */
  const skip = { depth: 0, name: '' }
  const tokens = markup.match(/<[^>]*>|[^<]+/g) ?? []

  const append = (value) => {
    const normalized = collapseSpace ? value.replace(/\s+/g, ' ') : value
    if (normalized === '') return
    text += normalized
  }

  for (const token of tokens) {
    if (!token.startsWith('<')) {
      if (skip.depth > 0) continue
      let value = decodeEntities(token)
      if (capture !== null) {
        append(value)
      } else if (textTags === null) {
        if (collapseSpace) value = value.replace(/\s+/g, ' ')
        append(value)
      }
      continue
    }
    if (token.startsWith('<!--') || token.startsWith('<?') || token.startsWith('<!')) continue

    const closing = token[1] === '/'
    const selfClosing = /\/>$/.test(token)
    const nameMatch = /^<\/?\s*([A-Za-z_][\w.:-]*)/.exec(token)
    if (nameMatch === null) continue
    const rawName = nameMatch[1]
    const name = localName(rawName)

    if (skip.depth > 0) {
      if (!closing && !selfClosing && name === skip.name) skip.depth += 1
      if (closing && name === skip.name) skip.depth -= 1
      continue
    }

    if (closing && capture !== null && name === capture) {
      captureDepth -= 1
      if (captureDepth === 0) capture = null
      continue
    }

    if (!closing && formulaTags.has(name)) {
      if (!selfClosing) {
        skip.depth = 1
        skip.name = name
      }
      text += FORMULA_MARKER
      placeholders.formula += 1
      continue
    }
    if (!closing && skipTags.has(name)) {
      if (!selfClosing) {
        skip.depth = 1
        skip.name = name
      }
      continue
    }
    if (!closing && imageTags.has(name)) {
      if (name === 'svg') {
        if (!selfClosing) {
          skip.depth = 1
          skip.name = name
        }
      }
      images.push({ src: attributeOf(token, ['src', 'href', 'data', 'embed']), offset: text.length, kind: name })
      text += IMAGE_MARKER
      placeholders.image += 1
      continue
    }
    if (!closing && breakTags.has(name)) {
      if (!text.endsWith('\n')) text += '\n'
      continue
    }
    if (!closing && textTags !== null && textTags.includes(name) && !selfClosing) {
      capture = name
      captureDepth = 1
      continue
    }
    if (closing && blockTags.has(name)) {
      if (!text.endsWith('\n')) text += '\n'
    }
  }

  const normalizedText = normalizeFlow(text)
  return { text: normalizedText, chars: visibleCharCount(normalizedText), placeholders, images }
}

/**
 * Read one attribute out of a raw start tag.
 *
 * @param {string} tag e.g. `<img src="a.png" />`
 * @param {string[]} candidates Attribute local names, in priority order.
 * @returns {string}
 */
export function attributeOf(tag, candidates) {
  for (const candidate of candidates) {
    const pattern = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${candidate}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i')
    const match = pattern.exec(tag)
    if (match !== null) {
      const value = match[2] ?? match[3] ?? ''
      return decodeEntities(value)
    }
  }
  return ''
}

/**
 * Collapse the whitespace our line breaks introduced, keeping the markers in
 * place.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeFlow(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
