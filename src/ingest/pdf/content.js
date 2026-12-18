/**
 * Content-stream extraction for one page: text, line breaks, figures, formulas.
 *
 * The output keeps the **source order**. Everything the extractor cannot
 * decode still leaves a marker at its original position:
 *
 *  - `[图]`  an image XObject (or inline image), whether or not its bytes could
 *            be turned into a servable file;
 *  - `[公式]` a typeset formula: a run on a math font (Symbol / Cambria Math /
 *            MT Extra / STIX ...) whose glyphs have no Unicode mapping, so the
 *            characters cannot be recovered;
 *  - `[?]`   run on an ordinary font with no usable encoding (CID font without
 *            `/ToUnicode`). Kept distinct from `[公式]` so a broken encoding is
 *            not presented as mathematics.
 *
 * Pdf.js-grade layout reconstruction is deliberately out of scope: we only use
 * the text-matrix Y coordinate to decide that a new line started, which is what
 * keeps paragraphs readable without pretending to be a typesetter.
 *
 * @module study-notes/ingest/pdf/content
 */

import { FORMULA_MARKER, IMAGE_MARKER, UNMAPPED_MARKER, visibleCharCount } from '../placeholder-marks.js'
import { Lexer, dictGet, isDict, nameValue } from './lexer.js'
import { loadFont } from './fonts.js'
import { extractImage } from './images.js'

export { FORMULA_MARKER, IMAGE_MARKER, UNMAPPED_MARKER }

/** How deep a Form XObject chain may nest before we stop recursing. */
const MAX_FORM_DEPTH = 8

/**
 * @typedef {object} PageContent
 * @property {string} text Text with markers, source order preserved.
 * @property {number} chars Decoded characters only (markers excluded).
 * @property {{ image: number, formula: number, unmapped: number }} placeholders
 * @property {{ label: string, offset: number, width: number, height: number, ok: boolean, ext: string|null, data: Buffer|null, reason: string|null }[]} images
 * @property {number} textRuns
 * @property {number} unmappedGlyphs
 * @property {string[]} unmappedFonts Font names behind `[?]` runs (diagnostics).
 * @property {number} droppedDecorations Decoration runs discarded (t18).
 * @property {number} droppedDecorationChars Characters those runs held.
 */

/**
 * Extract one page.
 *
 * @param {import('./document.js').PdfDocument} doc
 * @param {{ resources: Map<string, any>|undefined, dict: Map<string, any>, inherited: { mediaBox?: any, rotate?: number } }} page
 * @returns {PageContent}
 */
export function extractPageContent(doc, page) {
  const items = []
  const resources = doc.resourcesOf(page.resources)
  runContent(doc, doc.contentText(page.dict.get('Contents')), resources, items, 0)
  return assemble(items)
}

/**
 * Walk a content stream and push items in source order.
 *
 * @param {import('./document.js').PdfDocument} doc
 * @param {string} content latin1 content text.
 * @param {Map<string, any>|undefined} resources
 * @param {any[]} items
 * @param {number} depth
 * @returns {void}
 */
function runContent(doc, content, resources, items, depth) {
  if (content === '') return
  const fontDict = isDict(doc.resolve(dictGet(resources, 'Font'))) ? doc.resolve(dictGet(resources, 'Font')) : undefined
  const xobjects = isDict(doc.resolve(dictGet(resources, 'XObject'))) ? doc.resolve(dictGet(resources, 'XObject')) : undefined
  const fonts = new Map()

  const lexer = new Lexer(content)
  const operands = []
  let currentFont = null
  let fontSize = 10
  let lastY = null
  let lineY = 0

  const fontFor = (name) => {
    if (fonts.has(name)) return fonts.get(name)
    const fontRef = fontDict ? fontDict.get(name) : undefined
    const dict = doc.resolve(fontRef)
    const font = isDict(dict) ? loadFont(doc, dict) : null
    fonts.set(name, font)
    return font
  }

  while (!lexer.done) {
    const ch = lexer.peek()
    if (ch === '/') {
      operands.push(lexer.parseName())
      continue
    }
    if (ch === '(') {
      operands.push(lexer.parseLiteralString())
      continue
    }
    if (ch === '<') {
      operands.push(lexer.peek(1) === '<' ? lexer.parseDictionary() : lexer.parseHexString())
      continue
    }
    if (ch === '[') {
      operands.push(lexer.parseArray())
      continue
    }
    if (/[0-9+\-.]/.test(ch)) {
      operands.push(lexer.parseValue())
      continue
    }
    const operator = lexer.readBare()
    if (operator === '') {
      lexer.index += 1
      continue
    }

    switch (operator) {
      case 'Tf': {
        const name = operands.length >= 2 ? nameValue(operands[operands.length - 2]) : undefined
        const size = operands[operands.length - 1]
        if (typeof name === 'string') currentFont = fontFor(name)
        if (typeof size === 'number' && size !== 0) fontSize = Math.abs(size)
        break
      }
      case 'BT':
        // `BT` resets the text matrix to the identity, so the running Y goes
        // back to 0. `lastY` is kept: many writers wrap every single run in its
        // own BT/ET, and that must still produce line breaks between runs.
        lineY = 0
        break
      case 'Tm': {
        if (operands.length >= 6) {
          const y = operands[operands.length - 1]
          if (typeof y === 'number') lineY = y
        }
        break
      }
      case 'Td':
      case 'TD': {
        const tx = operands[operands.length - 2]
        const ty = operands[operands.length - 1]
        if (typeof tx === 'number' && typeof ty === 'number') lineY += ty
        break
      }
      case 'TL': {
        const leading = operands[operands.length - 1]
        if (typeof leading === 'number') lineY -= leading
        break
      }
      case 'T*':
        items.push({ kind: 'break' })
        lineY -= fontSize * 1.2
        break
      case 'Tj': {
        const raw = lastString(operands)
        if (raw !== undefined) emitText(raw, currentFont, items, () => lineY, (y) => (lastY = y), () => lastY, fontSize)
        break
      }
      case "'": {
        lineY -= fontSize * 1.2
        const raw = lastString(operands)
        if (raw !== undefined) emitText(raw, currentFont, items, () => lineY, (y) => (lastY = y), () => lastY, fontSize)
        break
      }
      case '"': {
        lineY -= fontSize * 1.2
        const raw = lastString(operands)
        if (raw !== undefined) emitText(raw, currentFont, items, () => lineY, (y) => (lastY = y), () => lastY, fontSize)
        break
      }
      case 'TJ': {
        const array = operands[operands.length - 1]
        if (Array.isArray(array)) {
          let buffer = ''
          for (const part of array) {
            if (part && part.type === 'string') buffer += part.value
            else if (typeof part === 'number' && part < -180) buffer += ' '
          }
          if (buffer !== '') emitText(buffer, currentFont, items, () => lineY, (y) => (lastY = y), () => lastY, fontSize)
        }
        break
      }
      case 'Do': {
        const name = nameValue(operands[operands.length - 1])
        const ref = name !== undefined && xobjects ? xobjects.get(name) : undefined
        const xobject = doc.resolve(ref)
        if (isDict(xobject)) {
          const subtype = nameValue(doc.resolve(xobject.get('Subtype')))
          if (subtype === 'Image') {
            items.push({ kind: 'image', image: extractImage(doc, ref) })
          } else if (subtype === 'Form' && depth < MAX_FORM_DEPTH) {
            // A Form XObject carries its own resources; the page's are the fallback.
            const formResources = isDict(doc.resolve(xobject.get('Resources')))
              ? doc.resolve(xobject.get('Resources'))
              : resources
            runContent(doc, doc.streamData(ref).data.toString('latin1'), formResources, items, depth + 1)
          }
        }
        break
      }
      case 'BI': {
        // Inline image: `<dict> ID <binary> EI`. We only need its position and
        // dictionary; the binary payload is skipped.
        const start = lexer.index
        const idIndex = content.indexOf('ID', start)
        const afterId = idIndex === -1 ? content.length : idIndex + 2
        const dictText = content.slice(start, idIndex === -1 ? content.length : idIndex)
        const dict = parseInlineDict(dictText)
        const eiIndex = findInlineImageEnd(content, afterId)
        lexer.index = eiIndex
        items.push({ kind: 'image', image: extractImage(doc, dict) })
        break
      }
      case 'gs':
      case 'q':
      case 'Q':
      case 'cm':
        break
      default:
        break
    }
    operands.length = 0
  }
}

/**
 * Emit a text run, inserting a line break when the text matrix jumped.
 *
 * @param {string} raw latin1 bytes of the run.
 * @param {import('./fonts.js').PdfFont|null} font
 * @param {any[]} items
 * @param {() => number} currentLineY
 * @param {(y: number) => void} setLastY
 * @param {() => number|null} getLastY
 * @param {number} fontSize
 * @returns {void}
 */
function emitText(raw, font, items, currentLineY, setLastY, getLastY, fontSize) {
  const y = currentLineY()
  const previous = getLastY()
  if (previous !== null && Math.abs(y - previous) > fontSize * 0.6) items.push({ kind: 'break' })
  setLastY(y)
  if (!font) {
    items.push({ kind: 'placeholder', marker: UNMAPPED_MARKER, reason: 'no-font' })
    return
  }
  const decoded = font.decode(raw)
  if (isDecorationRun(decoded.text, font)) {
    // Page furniture (a Type1 `FzBookMaker…` font with no `/ToUnicode`) decodes
    // to a run of ASCII punctuation such as `!"#$%&'()*`. It is not prose and it
    // pollutes every note built from this page, so the run is dropped instead of
    // being carried into the text. Counted so a caller can see it happened.
    items.push({ kind: 'dropped-decoration', chars: [...decoded.text].length })
    return
  }
  if (decoded.text !== '') items.push({ kind: 'text', text: decoded.text })
  if (decoded.pua > 0) {
    // Mapped by the CMap, but no font can draw a Private Use Area code point —
    // a browser shows a box (`▮`). Same placeholder as an unmapped glyph.
    items.push({
      kind: 'placeholder',
      marker: UNMAPPED_MARKER,
      reason: 'private-use-area',
      unmapped: decoded.pua,
      font: font.baseFont,
    })
  }
  if (decoded.control > 0) {
    // Control code points are invisible, so a damaged page looks healthy while
    // the characters travel into notes and prompts. One `[?]` marks the spot.
    items.push({
      kind: 'placeholder',
      marker: UNMAPPED_MARKER,
      reason: 'control-character',
      unmapped: decoded.control,
      font: font.baseFont,
    })
  }
  if (decoded.unmapped > 0) {
    // Math fonts are the one case where we *know* the missing glyphs were a
    // formula; everything else may be a broken encoding, so it stays `[?]`.
    items.push({
      kind: 'placeholder',
      marker: font.isMath ? FORMULA_MARKER : UNMAPPED_MARKER,
      reason: font.isMath ? 'math-font-unmapped' : 'unmapped-glyphs',
      unmapped: decoded.unmapped,
      font: font.baseFont,
    })
  }
}

/**
 * Is this run page furniture rather than prose?
 *
 * Rule (t18, from the t17 report): a run of **two or more printable ASCII
 * punctuation characters with no letter or digit**, decoded through the
 * encoding fallback — i.e. the font has no `/ToUnicode` at all, which is the
 * only way a PDF turns glyph ids into ASCII punctuation. Requiring "no
 * `/ToUnicode`" keeps real text fonts out of the rule, and digit-bearing runs
 * such as `(2.4-0.5)` are never touched because they contain digits.
 *
 * @param {string} text
 * @param {import('./fonts.js').PdfFont} font
 * @returns {boolean}
 */
export function isDecorationRun(text, font) {
  if (typeof text !== 'string' || text.length < 2) return false
  // Only runs that came out of the *encoding fallback* can be furniture: a font
  // with a real `/ToUnicode` maps to characters the author put there.
  if (font === null || font === undefined || font.toUnicode !== null) return false
  // Any letter or digit means it is content (`(2.4-0.5)` must survive).
  if (/[A-Za-z0-9]/.test(text)) return false
  // CJK and full-width punctuation are never page furniture here.
  if (/[\u3000-\u303F\u4E00-\u9FFF\uFF00-\uFFEF]/.test(text)) return false
  // What is left must be the Latin punctuation an encoding fallback produces:
  // ASCII punctuation, Latin-1 symbols, and the typographic forms the standard
  // encodings normalise quotes/dashes into (0x27 becomes U+2019, for instance).
  return /^[\x20-\x7e\u00a0-\u00ff\u2010-\u203a\ufb01\ufb02]+$/.test(text)
}

/** The last string operand of an operator. */
function lastString(operands) {
  for (let i = operands.length - 1; i >= 0; i -= 1) {
    const value = operands[i]
    if (value && value.type === 'string') return value.value
  }
  return undefined
}

/**
 * Parse the dictionary of an inline image (`BI /W 8 /H 8 /CS /RGB ID ...`).
 *
 * @param {string} source
 * @returns {Map<string, any>}
 */
function parseInlineDict(source) {
  const lexer = new Lexer(source)
  const dict = new Map()
  for (;;) {
    lexer.skipSpace()
    if (lexer.index >= source.length) break
    if (lexer.peek() !== '/') {
      lexer.index += 1
      continue
    }
    const key = lexer.parseName().value
    const value = lexer.parseValue()
    dict.set(key, value)
  }
  // `BI` abbreviations.
  const aliases = { W: 'Width', H: 'Height', BPC: 'BitsPerComponent', CS: 'ColorSpace', F: 'Filter', IM: 'ImageMask' }
  for (const [short, long] of Object.entries(aliases)) {
    if (dict.has(short) && !dict.has(long)) dict.set(long, dict.get(short))
  }
  const colourAliases = { G: 'DeviceGray', RGB: 'DeviceRGB' }
  const colour = nameValue(dict.get('ColorSpace'))
  if (colour && colourAliases[colour]) dict.set('ColorSpace', { type: 'name', value: colourAliases[colour] })
  return dict
}

/**
 * Find the end of an inline image payload (`EI` at a token boundary).
 *
 * @param {string} content
 * @param {number} from
 * @returns {number}
 */
function findInlineImageEnd(content, from) {
  const pattern = /\sEI(?=[\s]|$)/g
  pattern.lastIndex = from
  const match = pattern.exec(content)
  return match === null ? content.length : match.index + match[0].length
}

/**
 * Turn items into the final page record.
 *
 * @param {any[]} items
 * @returns {PageContent}
 */
function assemble(items) {
  let text = ''
  let textRuns = 0
  let unmappedGlyphs = 0
  let droppedDecorations = 0
  let droppedDecorationChars = 0
  const placeholders = { image: 0, formula: 0, unmapped: 0 }
  const images = []
  const unmappedFonts = new Set()

  for (const item of items) {
    if (item.kind === 'text') {
      text += item.text
      textRuns += 1
      continue
    }
    if (item.kind === 'break') {
      if (!text.endsWith('\n')) text += '\n'
      continue
    }
    if (item.kind === 'dropped-decoration') {
      droppedDecorations += 1
      droppedDecorationChars += item.chars ?? 0
      continue
    }
    if (item.kind === 'placeholder') {
      unmappedGlyphs += item.unmapped ?? 0
      if (item.font) unmappedFonts.add(item.font)
      if (item.marker === IMAGE_MARKER) placeholders.image += 1
      else if (item.marker === FORMULA_MARKER) placeholders.formula += 1
      else placeholders.unmapped += 1
      text += item.marker
      continue
    }
    if (item.kind === 'image') {
      placeholders.image += 1
      images.push({
        // Page-local numbering on purpose: a page cannot know the book. The
        // book-unique `fig-NNN` a file is named after is assigned once, across
        // all pages, in `materializeFigures()` (`src/ingest/index.js`) — do not
        // write files straight from this label, that is what made two pages'
        // `fig-001` overwrite each other.
        label: `fig-${String(images.length + 1).padStart(3, '0')}`,
        offset: text.length,
        width: item.image.width,
        height: item.image.height,
        ok: item.image.ok,
        ext: item.image.ext,
        data: item.image.data,
        reason: item.image.reason,
      })
      text += IMAGE_MARKER
    }
  }

  const normalized = normalizePageText(text)
  return {
    text: normalized,
    // One definition of "字数" across every format: characters a reader sees,
    // markers and whitespace excluded. The scanned verdict uses the same one.
    chars: visibleCharCount(normalized),
    placeholders,
    images,
    textRuns,
    unmappedGlyphs,
    unmappedFonts: [...unmappedFonts],
    // Page furniture runs dropped instead of being carried into the text.
    droppedDecorations,
    droppedDecorationChars,
  }
}

/**
 * Tidy the assembled text without moving any marker: collapse runs of spaces,
 * trim line ends, and cap blank lines at one.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizePageText(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
