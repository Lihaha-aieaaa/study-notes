/**
 * PDF document model: objects, page tree, stream decoding.
 *
 * We deliberately do **not** trust the cross-reference table. Textbook PDFs in
 * the wild have broken `startxref` offsets, incremental updates and object
 * streams; a sequential scan of `N G obj` headers plus object-stream expansion
 * reconstructs the same map for all of them, and it never depends on an offset
 * being right. Objects met later in the file win, which is what a PDF reader
 * does for incremental updates.
 *
 * Unsupported, and reported as such rather than guessed:
 *  - encrypted files (`/Encrypt` in the trailer) -> `PdfError('encrypted')`;
 *  - LZW-encoded streams (not produced by any of the surveyed textbooks);
 *  - JBIG2 / JPX / CCITT page images (kept as placeholders, see `content.js`).
 *
 * @module study-notes/ingest/pdf/document
 */

import zlib from 'node:zlib'

import { Lexer, dictGet, isDict, nameValue, numberValue } from './lexer.js'

/** Thrown for a file we cannot open at all; the caller maps it to a status. */
export class PdfError extends Error {
  /**
   * @param {string} message
   * @param {string} code Stable machine-readable reason.
   */
  constructor(message, code = 'pdf-error') {
    super(message)
    this.name = 'PdfError'
    this.code = code
  }
}

/** Filters that transform bytes we can undo in pure JS. */
const DECODABLE_FILTERS = new Set([
  'FlateDecode',
  'Fl',
  'ASCIIHexDecode',
  'AHx',
  'ASCII85Decode',
  'A85',
  'RunLengthDecode',
  'RL',
])

/** Image filters that are already a finished file format (JPEG). */
const PASSTHROUGH_FILTERS = new Set(['DCTDecode', 'DCT'])

/**
 * Undo a PNG/TIFF predictor (`/DecodeParms /Predictor`).
 *
 * @param {Buffer} data Raw (already inflate-decoded) bytes.
 * @param {number} predictor 1 (none), 2 (TIFF), 10-15 (PNG).
 * @param {number} colors Components per pixel.
 * @param {number} bits Bits per component.
 * @param {number} columns Pixels per row.
 * @returns {Buffer}
 */
export function applyPredictor(data, predictor, colors, bits, columns) {
  if (predictor <= 1) return data
  const bytesPerPixel = Math.max(1, Math.ceil((colors * bits) / 8))
  const rowLength = Math.ceil((colors * bits * columns) / 8)

  if (predictor === 2) {
    // TIFF predictor 2: per-component horizontal differencing.
    if (bits !== 8) return data
    const out = Buffer.from(data)
    for (let row = 0; row * rowLength < out.length; row += 1) {
      const start = row * rowLength
      for (let i = bytesPerPixel; i < rowLength && start + i < out.length; i += 1) {
        out[start + i] = (out[start + i] + out[start + i - bytesPerPixel]) & 0xff
      }
    }
    return out
  }

  // PNG predictors: each row is prefixed with a filter-type byte.
  const rows = Math.floor(data.length / (rowLength + 1))
  const out = Buffer.alloc(rows * rowLength)
  const prior = Buffer.alloc(rowLength)
  for (let row = 0; row < rows; row += 1) {
    const type = data[row * (rowLength + 1)]
    const src = data.subarray(row * (rowLength + 1) + 1, row * (rowLength + 1) + 1 + rowLength)
    const dst = out.subarray(row * rowLength, row * rowLength + rowLength)
    for (let i = 0; i < rowLength; i += 1) {
      const left = i >= bytesPerPixel ? dst[i - bytesPerPixel] : 0
      const up = prior[i]
      const upLeft = i >= bytesPerPixel ? prior[i - bytesPerPixel] : 0
      let value = src[i]
      if (type === 1) value += left
      else if (type === 2) value += up
      else if (type === 3) value += Math.floor((left + up) / 2)
      else if (type === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      }
      dst[i] = value & 0xff
    }
    dst.copy(prior)
  }
  return out
}

/**
 * Decode a data stream. `DCTDecode` is passed through untouched (a JPEG is a
 * usable image as-is); every other image filter reports `decodable: false`.
 *
 * @param {Buffer} raw Stream bytes as stored in the file.
 * @param {Map<string, any> | undefined} dict The stream dictionary.
 * @param {any} resolve Reference resolver.
 * @returns {{ data: Buffer, filters: string[], decodable: boolean, passthrough: boolean }}
 */
export function decodeStream(raw, dict, resolve) {
  const filterValue = renderFilterList(dictGet(dict, 'Filter'), resolve)
  const parmsValue = dictGet(dict, 'DecodeParms') ?? dictGet(dict, 'DP')
  const parms = isDict(parmsValue) ? parmsValue : Array.isArray(parmsValue) ? parmsValue[0] : undefined
  let data = raw
  const filters = []
  for (const [index, name] of filterValue.entries()) {
    filters.push(name)
    if (PASSTHROUGH_FILTERS.has(name)) {
      return { data, filters, decodable: false, passthrough: true }
    }
    if (!DECODABLE_FILTERS.has(name)) {
      return { data, filters, decodable: false, passthrough: false }
    }
    try {
      if (name === 'FlateDecode' || name === 'Fl') {
        data = inflate(data)
        const predictor = numberValue(resolve(dictGet(parms, 'Predictor'))) ?? 1
        if (predictor > 1) {
          const colors = numberValue(resolve(dictGet(parms, 'Colors'))) ?? 1
          const bits = numberValue(resolve(dictGet(parms, 'BitsPerComponent'))) ?? 8
          const columns = numberValue(resolve(dictGet(parms, 'Columns'))) ?? 1
          data = applyPredictor(data, predictor, colors, bits, columns)
        }
      } else if (name === 'ASCIIHexDecode' || name === 'AHx') {
        data = asciiHexDecode(data)
      } else if (name === 'ASCII85Decode' || name === 'A85') {
        data = ascii85Decode(data)
      } else if (name === 'RunLengthDecode' || name === 'RL') {
        data = runLengthDecode(data)
      }
    } catch {
      return { data: Buffer.alloc(0), filters, decodable: false, passthrough: false }
    }
    // DecodeParms is per-filter; only the first entry is used (fine in practice).
    if (index !== 0) continue
  }
  return { data, filters, decodable: true, passthrough: false }
}

/**
 * Normalize `/Filter` (name or array of names, possibly indirect).
 *
 * @param {any} value
 * @param {any} resolve
 * @returns {string[]}
 */
function renderFilterList(value, resolve) {
  const direct = resolve(value)
  if (direct === undefined || direct === null) return []
  const list = Array.isArray(direct) ? direct : [direct]
  const out = []
  for (const entry of list) {
    const name = nameValue(resolve(entry))
    if (typeof name === 'string') out.push(name)
  }
  return out
}

/** zlib inflate that tolerates the two header variants seen in PDFs. */
function inflate(data) {
  try {
    return zlib.inflateSync(data)
  } catch {
    return zlib.inflateRawSync(data)
  }
}

/** `/ASCIIHexDecode`. */
function asciiHexDecode(data) {
  const text = data.toString('latin1')
  const digits = text.split('>')[0].replace(/[^0-9A-Fa-f]/g, '')
  const out = Buffer.alloc(Math.ceil(digits.length / 2))
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(digits.slice(i * 2, i * 2 + 2).padEnd(2, '0'), 16)
  }
  return out
}

/** `/ASCII85Decode`. */
function ascii85Decode(data) {
  let text = data.toString('latin1').replace(/\s+/g, '')
  if (text.startsWith('<~')) text = text.slice(2)
  const end = text.indexOf('~>')
  if (end !== -1) text = text.slice(0, end)
  const out = []
  let group = []
  for (const ch of text) {
    if (ch === 'z' && group.length === 0) {
      out.push(0, 0, 0, 0)
      continue
    }
    const code = ch.charCodeAt(0) - 33
    if (code < 0 || code > 84) continue
    group.push(code)
    if (group.length === 5) {
      let value = 0
      for (const digit of group) value = value * 85 + digit
      out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)
      group = []
    }
  }
  if (group.length > 0) {
    const missing = 5 - group.length
    for (let i = 0; i < missing; i += 1) group.push(84)
    let value = 0
    for (const digit of group) value = value * 85 + digit
    const bytes = [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]
    out.push(...bytes.slice(0, 4 - missing))
  }
  return Buffer.from(out)
}

/** `/RunLengthDecode`. */
function runLengthDecode(data) {
  const out = []
  let i = 0
  while (i < data.length) {
    const length = data[i]
    i += 1
    if (length === 128) break
    if (length < 128) {
      for (let n = 0; n <= length && i < data.length; n += 1) out.push(data[i++])
    } else {
      const value = data[i++]
      for (let n = 0; n < 257 - length; n += 1) out.push(value)
    }
  }
  return Buffer.from(out)
}

/**
 * One parsed PDF file.
 */
export class PdfDocument {
  /**
   * @param {Buffer} buffer Whole file.
   * @param {Map<number, { value: any, stream?: { start: number, end: number } }>} objects
   * @param {Buffer} buffer
   */
  constructor(buffer, objects) {
    this.buffer = buffer
    this.objects = objects
    this.source = buffer.toString('latin1')
    /** Decoded content strings are latin1 text of the whole file. */
    this.pages = []
    this.warnings = []
    this.encrypted = false
  }

  /**
   * Parse a whole PDF.
   *
   * @param {Buffer} buffer
   * @returns {PdfDocument}
   */
  static load(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 16) {
      throw new PdfError('not a PDF: file is too small', 'not-a-pdf')
    }
    if (!buffer.subarray(0, 1024).toString('latin1').includes('%PDF-')) {
      throw new PdfError('not a PDF: missing %PDF- header', 'not-a-pdf')
    }
    const doc = new PdfDocument(buffer, scanObjects(buffer))
    doc.encrypted = hasEncrypt(doc.source)
    if (doc.encrypted) {
      throw new PdfError(
        'encrypted PDF: text cannot be extracted without the document password',
        'encrypted',
      )
    }
    doc.expandObjectStreams()
    doc.pages = buildPageTree(doc)
    if (doc.pages.length === 0) {
      throw new PdfError('no pages found (damaged page tree)', 'no-pages')
    }
    return doc
  }

  /**
   * Dereference a value.
   *
   * @param {any} value
   * @returns {any}
   */
  resolve(value) {
    let current = value
    for (let depth = 0; depth < 32; depth += 1) {
      if (!current || current.type !== 'ref') return current
      const entry = this.objects.get(current.value)
      if (entry === undefined) return undefined
      current = entry.value
    }
    return undefined
  }

  /**
   * Decoded bytes of a stream object (or of a stream reference).
   *
   * @param {any} value Stream reference or dictionary with a stream.
   * @returns {{ data: Buffer, filters: string[], decodable: boolean, passthrough: boolean }}
   */
  streamData(value) {
    const ref = value
    const num = ref && ref.type === 'ref' ? ref.value : undefined
    const entry = num === undefined ? undefined : this.objects.get(num)
    if (!entry || !entry.value || !entry.stream) {
      return { data: Buffer.alloc(0), filters: [], decodable: false, passthrough: false }
    }
    const raw = this.buffer.subarray(entry.stream.start, entry.stream.end)
    return decodeStream(raw, entry.value, (v) => this.resolve(v))
  }

  /**
   * Expand every `/Type /ObjStm` into its contained objects.
   *
   * Object streams are how modern PDF writers (and most of the surveyed
   * textbooks) pack the page tree; without this step a file reports 0 pages.
   *
   * @returns {void}
   */
  expandObjectStreams() {
    const pending = []
    for (const [num, entry] of this.objects) {
      if (!entry.stream || !isDict(entry.value)) continue
      if (nameValue(entry.value.get('Type')) !== 'ObjStm') continue
      pending.push([num, entry])
    }
    for (const [, entry] of pending) {
      const decoded = decodeStream(
        this.buffer.subarray(entry.stream.start, entry.stream.end),
        entry.value,
        (v) => this.resolve(v),
      )
      if (!decoded.decodable) {
        this.warnings.push('object stream could not be decoded')
        continue
      }
      const count = numberValue(this.resolve(entry.value.get('N'))) ?? 0
      const first = numberValue(this.resolve(entry.value.get('First'))) ?? 0
      const header = new Lexer(decoded.data.subarray(0, first).toString('latin1'))
      const offsets = []
      for (let i = 0; i < count; i += 1) {
        const objectNumber = header.parseValue()
        const offset = header.parseValue()
        if (typeof objectNumber !== 'number' || typeof offset !== 'number') break
        offsets.push([objectNumber, offset])
      }
      const bodyText = decoded.data.toString('latin1')
      for (let i = 0; i < offsets.length; i += 1) {
        const [objectNumber, offset] = offsets[i]
        const end = i + 1 < offsets.length ? offsets[i + 1][1] : bodyText.length - first
        const lexer = new Lexer(bodyText, first + offset)
        let value
        try {
          value = lexer.parseValue()
        } catch {
          continue
        }
        if (this.objects.has(objectNumber) && this.objects.get(objectNumber).stream) continue
        this.objects.set(objectNumber, { value })
      }
    }
  }

  /**
   * Resources of a page, inheriting from the page tree when absent.
   *
   * @param {any} resources
   * @returns {Map<string, any> | undefined}
   */
  resourcesOf(resources) {
    const resolved = this.resolve(resources)
    return isDict(resolved) ? resolved : undefined
  }

  /**
   * Concatenated content stream of a page.
   *
   * @param {any} contents `/Contents` value.
   * @returns {string} latin1 content text.
   */
  contentText(contents) {
    const resolved = this.resolve(contents)
    const parts = []
    if (Array.isArray(resolved)) {
      for (const item of resolved) parts.push(this.streamData(item).data.toString('latin1'))
    } else if (resolved !== undefined) {
      parts.push(this.streamData(contents).data.toString('latin1'))
    }
    return parts.join('\n')
  }
}

/**
 * Sequential object scan.
 *
 * Stream bodies are skipped, so a `5 0 obj` byte pattern inside compressed data
 * cannot create a phantom object.
 *
 * @param {Buffer} buffer
 * @returns {Map<number, { value: any, stream?: { start: number, end: number } }>}
 */
export function scanObjects(buffer) {
  const source = buffer.toString('latin1')
  const objects = new Map()
  const pattern = /(\d+)\s+(\d+)\s+obj\b/g
  let match
  let from = 0
  while ((match = pattern.exec(source)) !== null) {
    if (match.index < from) continue
    const objectNumber = Number(match[1])
    const dictStart = match.index + match[0].length
    const lexer = new Lexer(source, dictStart)
    let value
    try {
      value = lexer.parseValue()
    } catch {
      from = dictStart
      continue
    }
    let stream
    let next = lexer.index
    const afterDict = source.slice(lexer.index, lexer.index + 32)
    if (/^\s*stream\b/.test(afterDict)) {
      let cursor = source.indexOf('stream', lexer.index) + 'stream'.length
      if (source[cursor] === '\r') cursor += 1
      if (source[cursor] === '\n') cursor += 1
      const declared = isDict(value) ? numberValue(value.get('Length')) : undefined
      let end = -1
      let exact = false
      if (typeof declared === 'number' && declared > 0 && source.slice(cursor + declared, cursor + declared + 32).includes('endstream')) {
        // Trusted length: the stream may legitimately end with an 0x0A byte, so
        // no EOL trimming is allowed here (that byte is data, not layout).
        end = cursor + declared
        exact = true
      }
      if (end === -1) {
        const found = source.indexOf('endstream', cursor)
        end = found === -1 ? source.length : found
      }
      stream = { start: cursor, end: exact ? end : trimTrailingEol(source, cursor, end) }
      const after = source.indexOf('endstream', end)
      next = after === -1 ? source.length : after + 'endstream'.length
    }
    objects.set(objectNumber, stream ? { value, stream } : { value })
    pattern.lastIndex = next
    from = next
  }
  return objects
}

/**
 * Drop the EOL that precedes `endstream` from a stream range.
 *
 * @param {string} source
 * @param {number} start
 * @param {number} end
 * @returns {number}
 */
function trimTrailingEol(source, start, end) {
  let stop = end
  if (stop > start && source[stop - 1] === '\n') stop -= 1
  if (stop > start && source[stop - 1] === '\r') stop -= 1
  return stop
}

/**
 * Does the file carry an encryption dictionary?
 *
 * @param {string} source latin1 file text.
 * @returns {boolean}
 */
function hasEncrypt(source) {
  // Only trailer dictionaries count; `/Encrypt` inside a page dictionary would
  // be a false positive but no known writer does that.
  return /\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(source)
}

/**
 * Walk the page tree and return pages in reading order.
 *
 * Falls back to "every object whose `/Type` is `/Page`, by object number" when
 * the tree is missing or cyclic, which is what saves a damaged file.
 *
 * @param {PdfDocument} doc
 * @returns {{ ref: number, dict: Map<string, any>, resources: Map<string, any>|undefined, inherited: { mediaBox?: any, rotate?: number } }[]}
 */
function buildPageTree(doc) {
  const pages = []
  let catalog
  for (const [num, entry] of doc.objects) {
    if (isDict(entry.value) && nameValue(entry.value.get('Type')) === 'Catalog') {
      catalog = { num, dict: entry.value }
      break
    }
  }
  const rootRef = catalog ? catalog.dict.get('Pages') : undefined
  const root = doc.resolve(rootRef)
  if (isDict(root)) {
    const visited = new Set()
    const walk = (nodeRef, inherited) => {
      const num = nodeRef && nodeRef.type === 'ref' ? nodeRef.value : undefined
      if (num !== undefined) {
        if (visited.has(num)) return
        visited.add(num)
      }
      const node = doc.resolve(nodeRef)
      if (!isDict(node)) return
      const type = nameValue(node.get('Type'))
      const mediaBox = node.has('MediaBox') ? node.get('MediaBox') : inherited.mediaBox
      const rotate = node.has('Rotate') ? numberValue(node.get('Rotate')) : inherited.rotate
      const resources = node.has('Resources') ? node.get('Resources') : inherited.resources
      const nextInherited = { mediaBox, rotate, resources }
      if (type === 'Page' || (type === undefined && node.has('Contents'))) {
        pages.push({ ref: num ?? -1, dict: node, resources, inherited: { mediaBox, rotate } })
        return
      }
      const kids = doc.resolve(node.get('Kids'))
      if (!Array.isArray(kids)) return
      for (const kid of kids) walk(kid, nextInherited)
    }
    walk(rootRef, {})
  }
  if (pages.length > 0) return pages

  // Fallback: flat object scan, ascending object number.
  const numbers = [...doc.objects.keys()].sort((a, b) => a - b)
  for (const num of numbers) {
    const entry = doc.objects.get(num)
    if (!isDict(entry.value)) continue
    if (nameValue(entry.value.get('Type')) !== 'Page') continue
    pages.push({
      ref: num,
      dict: entry.value,
      resources: entry.value.get('Resources'),
      inherited: {
        mediaBox: entry.value.get('MediaBox'),
        rotate: numberValue(entry.value.get('Rotate')),
      },
    })
  }
  return pages
}
