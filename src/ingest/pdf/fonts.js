/**
 * Font decoding: bytes in a PDF string -> Unicode text.
 *
 * Two worlds:
 *  - **Simple fonts** (Type1 / TrueType): one byte per glyph, decoded through
 *    `/ToUnicode`, `/Encoding` (named table) or `/Encoding /Differences`.
 *  - **Composite fonts** (Type0 + Identity-H, what every Chinese textbook
 *    uses): two bytes per glyph, decoded **only** through `/ToUnicode`. Without
 *    that CMap the glyph ids mean nothing outside the embedded font program.
 *
 * Everything undecodable is reported as `unmapped`, never as a guess. The
 * caller turns that into `[公式]` on a math font (Symbol / Cambria Math /
 * MT Extra ...) and `[?]` elsewhere.
 *
 * @module study-notes/ingest/pdf/fonts
 */

import { isDict, nameValue } from './lexer.js'
import { decodeByte, glyphNameToUnicode } from '../encodings.js'

/**
 * CJK code points that 方正/Founder math fonts declare for math-italic letters.
 *
 * **Source, not a guess**: these are the destinations read out of the fonts'
 * own `ToUnicode` CMaps in 人教五•四学制数学八年级下册 (t17 diagnosis). The math
 * font `E-BX9-PK7481a5` declares
 *
 *     <0042> <0042> <7283>   A -> U+7283 犃
 *     <0043> <0043> <7285>   B -> U+7285 犅
 *     <0044> <0044> <7286>   C -> U+7286 犆
 *     <0045> <0045> <7287>   D -> U+7287 犇
 *     <0050> <0050> <7297>   O -> U+7297 犗
 *     <0062> <0062> <72aa>   a -> U+72aa 犪
 *     <0063> <0063> <72ab>   b -> U+72ab 犫
 *     <0064> <0064> <72ae>   c -> U+72ae 犮
 *
 * Decoding those CMaps faithfully produces `犃犅犆`, which a reader sees as
 * unrelated Chinese characters ("棺植" and friends) — the text volume was right
 * and the characters were wrong. This table restores the letters the page
 * actually prints; it is a plain map precisely so more fonts can be added as
 * they are found (append the pair, no code change).
 *
 * Only these exact code points are rewritten, so ordinary Chinese text is never
 * touched; the lookalike band starts at U+7280 and real prose does not use it.
 */
export const MATH_LOOKALIKES = new Map([
  // Uppercase. Each entry was read out of a font's own CMap: the source CID and
  // the lookalike destination follow `CID - 1 === ASCII(letter)` (0x42 -> 'A',
  // 0x4e -> 'M', 0x57 -> 'V'), which is also how the remaining letters would be
  // added if another book uses them.
  [0x7283, 'A'], // CID 0x42
  [0x7285, 'B'], // CID 0x43
  [0x7286, 'C'], // CID 0x44
  [0x7287, 'D'], // CID 0x45
  [0x7288, 'E'], // CID 0x46
  [0x7289, 'F'], // CID 0x47
  [0x728c, 'G'], // CID 0x48
  [0x728e, 'H'], // CID 0x49
  [0x7295, 'M'], // CID 0x4e
  [0x7296, 'N'], // CID 0x4f
  [0x7297, 'O'], // CID 0x50
  [0x7298, 'P'], // CID 0x51
  [0x7299, 'Q'], // CID 0x52
  [0x729a, 'R'], // CID 0x53
  [0x729b, 'S'], // CID 0x54
  [0x729c, 'T'], // CID 0x55
  [0x729e, 'V'], // CID 0x57
  // Lowercase (the same `CID - 1` rule).
  [0x72aa, 'a'], // CID 0x62
  [0x72ab, 'b'], // CID 0x63
  [0x72ae, 'c'], // CID 0x64
])

/** Private Use Area: mapped by the CMap, but no font can draw these. */
const PUA_START = 0xe000
const PUA_END = 0xf8ff

/**
 * Control code points a CMap can declare but no page shows: C0 (U+0000–U+001F),
 * DEL (U+007F) and the C1 block (U+0080–U+009F).
 *
 * Measured on the reference textbook: 711 of them inside the prose, declared by
 * a CJK font's own `ToUnicode`. A reader cannot see them, a note or a prompt
 * carries them invisibly, and nothing in the UI can reveal them — so they are
 * dropped from the text and reported, exactly like PUA. Whitespace that is
 * genuinely printable (space, and the line breaks this extractor inserts) is not
 * affected because it never arrives as a decoded glyph.
 *
 * @param {number} code
 * @returns {boolean}
 */
export function isControlCode(code) {
  return code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)
}

/**
 * Rewrite the lookalike code points in a decoded run back to letters.
 *
 * @param {string} text
 * @returns {string}
 */
export function restoreMathLookalikes(text) {
  let out = ''
  for (const char of text) {
    out += MATH_LOOKALIKES.get(char.codePointAt(0)) ?? char
  }
  return out
}

/** Font names that mean "this run is typeset mathematics". */
const MATH_FONT_PATTERN = /symbol|math|cambria|stix|mt.?extra|euclid|mathematica|latin.?modern|cm[a-z]{2}\b/i

/**
 * @typedef {object} DecodeResult
 * @property {string} text Decoded characters (may be empty).
 * @property {number} mapped Glyphs mapped to Unicode.
 * @property {number} unmapped Glyphs we could not map.
 * @property {number} pua Glyphs mapped into the Private Use Area (drawn as a box).
 * @property {number} control Glyphs mapped onto control code points (never visible).
 */

/**
 * A font, ready to decode strings.
 */
export class PdfFont {
  /**
   * @param {object} options
   * @param {string} options.baseFont
   * @param {Map<number, string> | null} options.toUnicode
   * @param {number} options.codeBytes Bytes per glyph (1 or 2).
   * @param {Map<number, string> | null} options.differences
   * @param {string} options.encoding Named base encoding.
   */
  constructor(options) {
    this.baseFont = options.baseFont
    this.toUnicode = options.toUnicode
    this.codeBytes = options.codeBytes
    this.differences = options.differences
    this.encoding = options.encoding
    /** Vertical writing (Identity-V): rarely used, but it is a different axis. */
    this.vertical = options.vertical === true
  }

  /** True when the font name says this is a math font. */
  get isMath() {
    return MATH_FONT_PATTERN.test(this.baseFont)
  }

  /**
   * Decode a raw byte string.
   *
   * A math font with **no** `ToUnicode` is refused outright: applying the
   * standard encodings to a Symbol/Cambria byte stream would silently turn
   * `\x61` into `a` where the source shows `α`, and a reader has no way to
   * notice. The caller turns the whole run into `[公式]` instead — the position
   * is kept, the characters are not invented.
   *
   * @param {string} raw latin1 string, one char per byte.
   * Two post-steps run over the decoded characters (t18, from the t17 report):
   *
   *  - **lookalikes** (`MATH_LOOKALIKES`) become the letters the page prints;
   *  - **PUA** (U+E000–U+F8FF) is reported as `pua` and kept out of the text: the
   *    CMap maps it, but no font can draw it, so a browser paints a box. The
   *    caller turns that into `[?]`, the same placeholder as an unmapped glyph;
   *  - **control code points** (C0 / DEL / C1) are reported as `control` and kept
   *    out of the text for the same reason: nobody can see them, but they would
   *    travel into every note and every prompt built from the page.
   *
   * @returns {DecodeResult}
   */
  decode(raw) {
    if (typeof raw !== 'string' || raw === '') return { text: '', mapped: 0, unmapped: 0, pua: 0, control: 0 }
    if (this.toUnicode === null && this.isMath) {
      return { text: '', mapped: 0, unmapped: Math.max(1, Math.ceil(raw.length / this.codeBytes)), pua: 0, control: 0 }
    }
    let text = ''
    let mapped = 0
    let unmapped = 0
    if (this.codeBytes === 2) {
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const code = (raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1)
        const ch = this.toUnicode?.get(code)
        if (ch === undefined || ch === null) {
          unmapped += 1
        } else {
          text += ch
          mapped += 1
        }
      }
      return finaliseRun(text, mapped, unmapped)
    }
    for (let i = 0; i < raw.length; i += 1) {
      const code = raw.charCodeAt(i) & 0xff
      let ch = this.toUnicode?.get(code)
      if (ch === undefined) ch = this.differences?.get(code)
      if (ch === undefined) ch = decodeByte(code, this.encoding)
      if (ch === undefined || ch === null) {
        unmapped += 1
      } else {
        text += ch
        mapped += 1
      }
    }
    return finaliseRun(text, mapped, unmapped)
  }
}

/**
 * Apply the t18 post-steps to a decoded run.
 *
 * @param {string} text Decoded characters, before lookalike/PUA handling.
 * @param {number} mapped Glyphs that mapped to a character.
 * @param {number} unmapped Glyphs with no mapping at all.
 * @returns {DecodeResult}
 */
function finaliseRun(text, mapped, unmapped) {
  if (text === '') return { text: '', mapped: 0, unmapped, pua: 0, control: 0 }
  let out = ''
  let pua = 0
  let control = 0
  for (const char of text) {
    const code = char.codePointAt(0)
    if (code >= PUA_START && code <= PUA_END) {
      pua += 1
      continue
    }
    if (isControlCode(code)) {
      control += 1
      continue
    }
    out += MATH_LOOKALIKES.get(code) ?? char
  }
  return { text: out, mapped, unmapped, pua, control }
}

/**
 * Build a decoder for a `/Font` dictionary.
 *
 * @param {import('./document.js').PdfDocument} doc
 * @param {Map<string, any>} fontDict
 * @returns {PdfFont}
 */
export function loadFont(doc, fontDict) {
  const subtype = nameValue(doc.resolve(fontDict.get('Subtype')))
  const baseFont = nameValue(doc.resolve(fontDict.get('BaseFont'))) ?? ''

  const toUnicodeEntry = fontDict.get('ToUnicode')
  let toUnicode = null
  let cmapBytes = 0
  if (toUnicodeEntry !== undefined) {
    const decoded = doc.streamData(toUnicodeEntry)
    if (decoded.decodable && decoded.data.length > 0) {
      const cmap = parseToUnicodeCMap(decoded.data)
      toUnicode = cmap.map
      cmapBytes = cmap.codeBytes
    }
  }

  if (subtype === 'Type0') {
    const encoding = nameValue(doc.resolve(fontDict.get('Encoding'))) ?? ''
    // Identity-H/V are two-byte, but a ToUnicode CMap may declare a one-byte
    // codespace; that declaration wins, otherwise the codes would be shifted.
    const codeBytes = cmapBytes === 1 ? 1 : 2
    return new PdfFont({
      baseFont,
      toUnicode,
      codeBytes,
      differences: null,
      encoding,
      vertical: encoding.endsWith('-V'),
    })
  }

  const encodingValue = doc.resolve(fontDict.get('Encoding'))
  let encodingName = 'StandardEncoding'
  let differences = null
  if (typeof nameValue(encodingValue) === 'string') {
    encodingName = nameValue(encodingValue)
  } else if (isDict(encodingValue)) {
    const base = nameValue(doc.resolve(encodingValue.get('BaseEncoding')))
    if (typeof base === 'string') encodingName = base
    differences = parseDifferences(doc, doc.resolve(encodingValue.get('Differences')))
  }
  return new PdfFont({ baseFont, toUnicode, codeBytes: 1, differences, encoding: encodingName })
}

/**
 * Turn a `/Differences` array (`[32 /space /exclam 40 /uni4E00 ...]`) into
 * code -> character.
 *
 * @param {import('./document.js').PdfDocument} doc
 * @param {any} differences
 * @returns {Map<number, string> | null}
 */
function parseDifferences(doc, differences) {
  if (!Array.isArray(differences)) return null
  const map = new Map()
  let code = 0
  for (const entry of differences) {
    const resolved = doc.resolve(entry)
    if (typeof resolved === 'number') {
      code = resolved
      continue
    }
    const name = nameValue(resolved)
    if (typeof name !== 'string') continue
    const ch = glyphNameToUnicode(name)
    if (ch !== null) map.set(code, ch)
    code += 1
  }
  return map.size > 0 ? map : null
}

/**
 * Parse a `ToUnicode` CMap.
 *
 * Handles `bfchar` (single) and `bfrange` (range, including the
 * `[<dst> <dst> ...]` array form). Destination values are UTF-16BE hex strings.
 * The first `codespacerange` decides how many bytes a source code has.
 *
 * @param {Buffer} data Decoded CMap stream bytes.
 * @returns {{ map: Map<number, string> | null, codeBytes: number }}
 */
export function parseToUnicodeCMap(data) {
  const text = data.toString('latin1')
  const map = new Map()
  const space = /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(text)
  const codeBytes = space ? Math.max(1, Math.ceil(space[1].length / 2)) : 2

  const bfchar = /beginbfchar([\s\S]*?)endbfchar/g
  for (const section of text.matchAll(bfchar)) {
    const hexPairs = section[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)
    for (const pair of hexPairs) {
      const source = Number.parseInt(pair[1], 16)
      const target = decodeUtf16Be(pair[2])
      if (target !== '') map.set(source, target)
    }
  }

  const bfrange = /beginbfrange([\s\S]*?)endbfrange/g
  for (const section of text.matchAll(bfrange)) {
    const rangePattern = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g
    for (const match of section[1].matchAll(rangePattern)) {
      const low = Number.parseInt(match[1], 16)
      const high = Number.parseInt(match[2], 16)
      if (high < low) continue
      if (match[3].startsWith('[')) {
        const items = [...match[5].matchAll(/<([0-9A-Fa-f]+)>/g)].map((m) => decodeUtf16Be(m[1]))
        for (let code = low; code <= high && code - low < items.length; code += 1) {
          if (items[code - low] !== '') map.set(code, items[code - low])
        }
        continue
      }
      const base = match[4]
      const start = decodeUtf16Be(base)
      if (start === '') continue
      const startCode = start.codePointAt(0)
      for (let code = low; code <= high; code += 1) {
        const offset = code - low
        map.set(code, String.fromCodePoint(startCode + offset))
      }
    }
  }

  return { map: map.size > 0 ? map : null, codeBytes }
}

/**
 * Decode a UTF-16BE hex string as used for CMap destinations.
 *
 * @param {string} hex
 * @returns {string}
 */
function decodeUtf16Be(hex) {
  let out = ''
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex
  for (let i = 0; i < padded.length; i += 4) {
    const unit = Number.parseInt(padded.slice(i, i + 4).padEnd(4, '0'), 16)
    if (Number.isNaN(unit)) return out
    out += String.fromCharCode(unit)
  }
  return out
}

/**
 * Read the `/Encoding`/`/BaseFont` of a font dictionary without building a
 * decoder — used for statistics and for the math-font decision.
 *
 * @param {import('./document.js').PdfDocument} doc
 * @param {any} fontRef
 * @returns {{ baseFont: string, subtype: string } | null}
 */
export function describeFont(doc, fontRef) {
  const dict = doc.resolve(fontRef)
  if (!isDict(dict)) return null
  return {
    baseFont: nameValue(doc.resolve(dict.get('BaseFont'))) ?? '',
    subtype: nameValue(doc.resolve(dict.get('Subtype'))) ?? '',
  }
}
