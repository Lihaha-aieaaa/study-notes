/**
 * PDF object lexer.
 *
 * Objects are represented without classes so they stay cheap and inspectable:
 *
 * | PDF          | JavaScript                          |
 * |--------------|-------------------------------------|
 * | dictionary   | `Map<string, value>`                |
 * | array        | `value[]`                           |
 * | name         | `{ type: 'name', value: string }`   |
 * | string       | `{ type: 'string', value: latin1 }` |
 * | indirect ref | `{ type: 'ref', value: number }`    |
 * | number/bool  | plain `number` / `boolean` / `null` |
 *
 * Byte strings are kept as `latin1` JavaScript strings: one char per byte, so
 * slicing never converts anything and `Buffer.from(value, 'latin1')` gives the
 * original bytes back.
 *
 * @module study-notes/ingest/pdf/lexer
 */

const WHITESPACE = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20])
const DELIMITERS = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25])

/**
 * A cursor over a latin1 PDF source.
 */
export class Lexer {
  /**
   * @param {string} source Whole file (or one decoded content stream) as latin1.
   * @param {number} [index] Start offset.
   */
  constructor(source, index = 0) {
    this.source = source
    this.index = index
  }

  /** Skip whitespace and `%` comments. */
  skipSpace() {
    const s = this.source
    while (this.index < s.length) {
      const code = s.charCodeAt(this.index)
      if (WHITESPACE.has(code)) {
        this.index += 1
      } else if (code === 0x25) {
        while (this.index < s.length && s.charCodeAt(this.index) !== 0x0a && s.charCodeAt(this.index) !== 0x0d) {
          this.index += 1
        }
      } else {
        break
      }
    }
  }

  /** Peek at the next raw character without consuming it. */
  peek(offset = 0) {
    return this.source[this.index + offset] ?? ''
  }

  /** True when the source has more non-space content. */
  get done() {
    this.skipSpace()
    return this.index >= this.source.length
  }

  /**
   * Read a bare token (operator or number) up to whitespace/delimiter.
   *
   * @returns {string}
   */
  readBare() {
    this.skipSpace()
    const s = this.source
    const start = this.index
    while (this.index < s.length) {
      const code = s.charCodeAt(this.index)
      if (WHITESPACE.has(code) || DELIMITERS.has(code)) break
      this.index += 1
    }
    return s.slice(start, this.index)
  }

  /**
   * Parse one value.
   *
   * @returns {any}
   */
  parseValue() {
    this.skipSpace()
    const s = this.source
    const ch = s[this.index]
    if (ch === undefined) return null
    if (ch === '/') return this.parseName()
    if (ch === '(') return this.parseLiteralString()
    if (ch === '<') {
      if (this.peek(1) === '<') return this.parseDictionary()
      return this.parseHexString()
    }
    if (ch === '[') return this.parseArray()
    const bare = this.readBare()
    if (bare === 'true') return true
    if (bare === 'false') return false
    if (bare === 'null') return null
    if (bare !== '' && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(bare)) {
      const value = Number(bare)
      // Indirect reference: `<int> <int> R`
      if (Number.isInteger(value) && value >= 0) {
        const save = this.index
        this.skipSpace()
        const genStart = this.index
        while (this.index < s.length && /[0-9]/.test(s[this.index])) this.index += 1
        const gen = s.slice(genStart, this.index)
        if (gen !== '') {
          this.skipSpace()
          if (s[this.index] === 'R' && !/[A-Za-z0-9]/.test(s[this.index + 1] ?? ' ')) {
            this.index += 1
            return { type: 'ref', value }
          }
        }
        this.index = save
      }
      return value
    }
    // An unknown bare word: hand it back as a name-like operator for callers
    // that tokenize content streams; `null` keeps object parsing forgiving.
    return bare === '' ? null : { type: 'keyword', value: bare }
  }

  /**
   * Parse a `/Name`, decoding `#XX` escapes.
   *
   * @returns {{ type: 'name', value: string }}
   */
  parseName() {
    const s = this.source
    this.index += 1 // '/'
    let out = ''
    while (this.index < s.length) {
      const ch = s[this.index]
      if (ch === '#' && /^[0-9A-Fa-f]{2}$/.test(s.slice(this.index + 1, this.index + 3))) {
        out += String.fromCharCode(Number.parseInt(s.slice(this.index + 1, this.index + 3), 16))
        this.index += 3
        continue
      }
      const code = s.charCodeAt(this.index)
      if (WHITESPACE.has(code) || DELIMITERS.has(code)) break
      out += ch
      this.index += 1
    }
    return { type: 'name', value: out }
  }

  /**
   * Parse a `(literal) string`, resolving escapes.
   *
   * @returns {{ type: 'string', value: string }}
   */
  parseLiteralString() {
    const s = this.source
    this.index += 1 // '('
    let depth = 1
    let out = ''
    while (this.index < s.length) {
      const ch = s[this.index]
      if (ch === '\\') {
        const next = s[this.index + 1]
        this.index += 2
        if (next === 'n') out += '\n'
        else if (next === 'r') out += '\r'
        else if (next === 't') out += '\t'
        else if (next === 'b') out += '\b'
        else if (next === 'f') out += '\f'
        else if (next === '\r') {
          if (s[this.index] === '\n') this.index += 1
        } else if (next === '\n') {
          // Line continuation: emit nothing.
        } else if (/[0-7]/.test(next ?? '')) {
          let digits = next
          while (digits.length < 3 && /[0-7]/.test(s[this.index] ?? '')) {
            digits += s[this.index]
            this.index += 1
          }
          out += String.fromCharCode(Number.parseInt(digits, 8) & 0xff)
        } else {
          out += next ?? ''
        }
        continue
      }
      if (ch === '(') {
        depth += 1
        out += ch
        this.index += 1
        continue
      }
      if (ch === ')') {
        depth -= 1
        this.index += 1
        if (depth === 0) break
        out += ch
        continue
      }
      out += ch
      this.index += 1
    }
    return { type: 'string', value: out }
  }

  /**
   * Parse a `<hex string>`.
   *
   * @returns {{ type: 'string', value: string }}
   */
  parseHexString() {
    const s = this.source
    const end = s.indexOf('>', this.index + 1)
    const stop = end === -1 ? s.length : end
    const digits = s.slice(this.index + 1, stop).replace(/[^0-9A-Fa-f]/g, '')
    this.index = end === -1 ? s.length : end + 1
    let out = ''
    for (let i = 0; i < digits.length; i += 2) {
      out += String.fromCharCode(Number.parseInt(digits.slice(i, i + 2).padEnd(2, '0'), 16))
    }
    return { type: 'string', value: out }
  }

  /**
   * Parse an array.
   *
   * @returns {any[]}
   */
  parseArray() {
    this.index += 1 // '['
    const out = []
    for (;;) {
      this.skipSpace()
      if (this.index >= this.source.length) break
      if (this.source[this.index] === ']') {
        this.index += 1
        break
      }
      const value = this.parseValue()
      if (value === null && this.source[this.index] === ']') {
        this.index += 1
        break
      }
      out.push(value)
    }
    return out
  }

  /**
   * Parse a dictionary.
   *
   * @returns {Map<string, any>}
   */
  parseDictionary() {
    const s = this.source
    this.index += 2 // '<<'
    const out = new Map()
    for (;;) {
      this.skipSpace()
      if (this.index >= s.length) break
      if (s[this.index] === '>' && s[this.index + 1] === '>') {
        this.index += 2
        break
      }
      const key = this.parseValue()
      if (!key || key.type !== 'name') break
      const value = this.parseValue()
      out.set(key.value, value)
    }
    return out
  }
}

/** Read `dict.get(key)` for a Map, returning `undefined` otherwise. */
export function dictGet(dict, key) {
  return dict instanceof Map ? dict.get(key) : undefined
}

/** Read a name value as a plain string, or undefined. */
export function nameValue(value) {
  return value && value.type === 'name' ? value.value : undefined
}

/** Read a string value's raw latin1 bytes, or undefined. */
export function stringValue(value) {
  return value && value.type === 'string' ? value.value : undefined
}

/** Read a number value, or undefined. */
export function numberValue(value) {
  return typeof value === 'number' ? value : undefined
}

/** True when the value is a dictionary. */
export function isDict(value) {
  return value instanceof Map
}
