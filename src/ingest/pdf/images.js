/**
 * Pull one image XObject out of a PDF as a file a browser can show.
 *
 * | PDF filter | Outcome |
 * |---|---|
 * | `DCTDecode`, 1 or 3 components | the bytes already *are* a browser-safe JPEG -> served as `.jpg` |
 * | `DCTDecode`, 4 components (CMYK/YCCK) | decoded and re-encoded as PNG — see below |
 * | none / `FlateDecode` + 8-bit RGB or Gray | re-wrapped as PNG (`png.js`) |
 * | `JBIG2Decode`, `CCITTFaxDecode`, `JPXDecode`, `LZWDecode` | not decodable in pure JS -> `[图]` only |
 *
 * ## Why 4-component JPEGs are re-encoded
 *
 * Browsers paint a 4-component Adobe JPEG as a **near-black rectangle**: the
 * samples are inverted CMYK and no browser un-inverts them. Measured on
 * 人教五•四学制数学八年级下册, 73 of 74 figures were that shape, and all 73 were
 * black in a real browser while the one grayscale figure rendered fine — the
 * route, the Content-Type and the `<img>` load event were all correct, the
 * bytes were not. `src/ingest/jpeg/decoder.js` decodes them and `png.js`
 * re-encodes RGB, so what lands on disk is something a browser can actually
 * paint.
 *
 * The unsupported column is the honest one: Chinese textbook scans are usually
 * JBIG2 or CCITT, and decoding those needs a native library. The design doc's
 * rule applies — the figure's *position* is kept with a placeholder, and the
 * page's own statistics say the text is missing, instead of pretending the
 * page was empty.
 *
 * @module study-notes/ingest/pdf/images
 */

import { decodeJpeg, inspectJpeg } from '../jpeg/decoder.js'
import { nameValue, numberValue } from './lexer.js'
import { encodePng } from './png.js'

/** Refuse to re-encode anything bigger than this (memory guard). */
const MAX_PIXELS = 40_000_000

/** Filters that string-encode the stream; they do not describe pixel format. */
const TEXT_FILTERS = new Set(['FlateDecode', 'Fl', 'ASCIIHexDecode', 'AHx', 'ASCII85Decode', 'A85', 'RunLengthDecode', 'RL'])

/**
 * @typedef {object} ExtractedImage
 * @property {boolean} ok
 * @property {'jpg'|'png'|null} ext
 * @property {Buffer|null} data
 * @property {number} width
 * @property {number} height
 * @property {string[]} filters
 * @property {string|null} reason Why extraction failed, when it did.
 */

/**
 * @param {import('./document.js').PdfDocument} doc
 * @param {any} imageRef Reference (or inline dictionary) of the image XObject.
 * @returns {ExtractedImage}
 */
export function extractImage(doc, imageRef) {
  const dict = doc.resolve(imageRef)
  if (!(dict instanceof Map)) {
    return { ok: false, ext: null, data: null, width: 0, height: 0, filters: [], reason: 'not-a-dictionary' }
  }
  const width = numberValue(doc.resolve(dict.get('Width'))) ?? 0
  const height = numberValue(doc.resolve(dict.get('Height'))) ?? 0
  const filterValue = doc.resolve(dict.get('Filter'))
  const filters = (Array.isArray(filterValue) ? filterValue : filterValue === undefined ? [] : [filterValue])
    .map((entry) => nameValue(doc.resolve(entry)))
    .filter((name) => typeof name === 'string')

  const base = { width, height, filters }
  const unsupported = filters.find((name) => !TEXT_FILTERS.has(name) && name !== 'DCTDecode')
  if (unsupported !== undefined) {
    return { ...base, ok: false, ext: null, data: null, reason: `filter:${unsupported}` }
  }
  if (dict.get('ImageMask') === true) {
    return { ...base, ok: false, ext: null, data: null, reason: 'image-mask' }
  }
  if (width <= 0 || height <= 0) {
    return { ...base, ok: false, ext: null, data: null, reason: 'no-dimensions' }
  }
  if (width * height > MAX_PIXELS) {
    return { ...base, ok: false, ext: null, data: null, reason: 'too-large' }
  }

  const stream = doc.streamData(imageRef)
  if (stream.passthrough && filters.includes('DCTDecode')) {
    return extractJpegStream(stream.data, base)
  }
  if (!stream.decodable) {
    return { ...base, ok: false, ext: null, data: null, reason: `undecodable:${filters.join('+') || 'raw'}` }
  }

  const bits = numberValue(doc.resolve(dict.get('BitsPerComponent'))) ?? 8
  if (bits !== 8) {
    return { ...base, ok: false, ext: null, data: null, reason: `bits:${bits}` }
  }
  const channels = colourChannels(doc, doc.resolve(dict.get('ColorSpace')))
  if (channels === 0) {
    return { ...base, ok: false, ext: null, data: null, reason: 'colorspace' }
  }
  const expected = width * height * channels
  if (stream.data.length < expected) {
    return { ...base, ok: false, ext: null, data: null, reason: 'short-pixels' }
  }
  try {
    const png = encodePng({ width, height, channels, data: stream.data.subarray(0, expected) })
    return { ...base, ok: true, ext: 'png', data: png, reason: null }
  } catch (error) {
    return { ...base, ok: false, ext: null, data: null, reason: `encode:${error.message}` }
  }
}

/**
 * A `DCTDecode` stream: serve it as-is when a browser can paint it, decode and
 * re-encode when it cannot.
 *
 * The decision is made from the JPEG header (component count), never from the
 * PDF's `/ColorSpace`: the two disagree in real files, and the header is what the
 * browser will actually act on.
 *
 * @param {Buffer} jpeg
 * @param {{ width: number, height: number, filters: string[] }} base
 * @returns {ExtractedImage}
 */
export function extractJpegStream(jpeg, base) {
  if (jpeg.length === 0) {
    return { ...base, ok: false, ext: null, data: null, reason: 'empty-stream' }
  }
  let info
  try {
    info = inspectJpeg(jpeg)
  } catch (error) {
    return { ...base, ok: false, ext: null, data: null, reason: `jpeg-header:${error.code ?? 'bad'}` }
  }
  // 1 and 3 components are painted correctly by every browser: hand them over
  // untouched (a JPEG stays far smaller than the PNG we would produce).
  if (info.components <= 3) {
    return { ...base, ok: true, ext: 'jpg', data: jpeg, reason: null }
  }
  // 4 components: decode + RGB PNG, otherwise the reader shows a black block.
  try {
    const image = decodeJpeg(jpeg)
    const png = encodePng({
      width: image.width,
      height: image.height,
      channels: image.channels,
      data: Buffer.from(image.data),
    })
    return { ...base, width: image.width, height: image.height, ok: true, ext: 'png', data: png, reason: null }
  } catch (error) {
    // Honest degradation: no file, `[图]` only, and the reason says why.
    return {
      ...base,
      ok: false,
      ext: null,
      data: null,
      reason: `jpeg-cmyk:${error.code ?? 'decode'}`,
    }
  }
}

/**
 * Component count for a colour space.
 *
 * @param {import('./document.js').PdfDocument} doc
 * @param {any} colourSpace
 * @returns {1|3|0} 0 = unsupported
 */
function colourChannels(doc, colourSpace) {
  const name = nameValue(colourSpace)
  if (name === 'DeviceGray' || name === 'G' || name === 'CalGray') return 1
  if (name === 'DeviceRGB' || name === 'RGB' || name === 'CalRGB') return 3
  if (Array.isArray(colourSpace)) {
    const family = nameValue(doc.resolve(colourSpace[0]))
    if (family === 'ICCBased') {
      const profile = doc.resolve(colourSpace[1])
      const components = profile instanceof Map ? numberValue(doc.resolve(profile.get('N'))) : undefined
      if (components === 1) return 1
      if (components === 3) return 3
      return 0
    }
    if (family === 'CalGray') return 1
    if (family === 'CalRGB') return 3
  }
  return 0
}
