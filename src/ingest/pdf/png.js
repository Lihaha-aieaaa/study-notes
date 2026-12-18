/**
 * Minimal PNG encoder for raw PDF bitmaps.
 *
 * Why: a PDF can hold a page figure as a *Flate-compressed raw bitmap*
 * (`/FlateDecode`), which is not a file any browser will display. The plugin's
 * figure route only serves real image files (`src/assets.js`), so those
 * bitmaps have to be wrapped into a container: PNG, because it is just
 * `zlib` + a few chunks that Node already has.
 *
 * Only the two colour layouts PDFs actually use for line art and screenshots
 * are produced: 8-bit grayscale and 8-bit RGB. Anything else is reported as
 * unsupported by the caller instead of being silently mangled.
 *
 * @module study-notes/ingest/pdf/png
 */

import zlib from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** CRC-32 table (PNG chunk checksums). */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

/**
 * CRC-32 of a buffer, as PNG requires.
 *
 * @param {Buffer} buffer
 * @returns {number}
 */
export function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Build one PNG chunk.
 *
 * @param {string} type Four ASCII bytes.
 * @param {Buffer} data
 * @returns {Buffer}
 */
function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBytes = Buffer.from(type, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([length, typeBytes, data, crc])
}

/**
 * Encode 8-bit samples as a PNG.
 *
 * @param {{ width: number, height: number, channels: 1|3, data: Buffer }} image
 * @returns {Buffer} PNG file bytes.
 */
export function encodePng(image) {
  const { width, height, channels } = image
  const rowLength = width * channels
  if (image.data.length < rowLength * height) {
    throw new Error(`png: expected ${rowLength * height} bytes, got ${image.data.length}`)
  }
  // Filter type 0 (none) per row keeps the encoder trivial; zlib does the work.
  const raw = Buffer.alloc((rowLength + 1) * height)
  for (let row = 0; row < height; row += 1) {
    raw[row * (rowLength + 1)] = 0
    image.data.copy(raw, row * (rowLength + 1) + 1, row * rowLength, row * rowLength + rowLength)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = channels === 1 ? 0 : 2 // colour type: grayscale / truecolour
  ihdr[10] = 0 // deflate
  ihdr[11] = 0 // adaptive filtering
  ihdr[12] = 0 // no interlace
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
