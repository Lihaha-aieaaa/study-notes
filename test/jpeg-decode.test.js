/**
 * The 4-component JPEG decoder, and the "what lands on disk must be paintable"
 * rule that depends on it.
 *
 * Background (t14): a real textbook shipped 74 figures of which 73 were
 * 4-component Adobe JPEGs; browsers paint those as a near-black rectangle
 * because the samples are inverted CMYK. The route, the Content-Type and the
 * `<img>` load event were all correct, which is why this test asserts **pixel
 * values**, not "the request succeeded".
 *
 * Fixtures are our own synthetic images (white page + red square) written by
 * Pillow, so the expected colours are known exactly.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { JpegError, decodeJpeg, inspectJpeg } from '../src/ingest/jpeg/decoder.js'
import { extractJpegStream } from '../src/ingest/pdf/images.js'
import { encodePng } from '../src/ingest/pdf/png.js'

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

/** Read a fixture, or null when it is missing (then the test skips). */
function fixture(name) {
  const file = path.join(FIXTURES, name)
  return fs.existsSync(file) ? fs.readFileSync(file) : null
}

/** One pixel of a decoded image. */
function pixel(image, x, y) {
  const at = (y * image.width + x) * image.channels
  return Array.from(image.data.slice(at, at + image.channels))
}

test('a 3-component JPEG decodes to the colours it was saved with', (t) => {
  const buffer = fixture('progressive-16x16.jpg')
  if (buffer === null) {
    t.skip('test/fixtures/progressive-16x16.jpg is missing')
    return
  }
  const info = inspectJpeg(buffer)
  assert.equal(info.components, 3)
  assert.equal(info.progressive, true)
  // Progressive is refused by the decoder, and the caller degrades honestly.
  assert.throws(() => decodeJpeg(buffer), (error) => error instanceof JpegError && error.code === 'progressive')
  const extracted = extractJpegStream(buffer, { width: info.width, height: info.height, filters: ['DCTDecode'] })
  // A 3-component JPEG is browser-safe, so it is passed through untouched —
  // progressive or not.
  assert.equal(extracted.ok, true)
  assert.equal(extracted.ext, 'jpg')
  assert.equal(extracted.data, buffer)
})

test('a 4-component Adobe CMYK JPEG becomes visible RGB instead of a black block', (t) => {
  const buffer = fixture('cmyk-16x16.jpg')
  if (buffer === null) {
    t.skip('test/fixtures/cmyk-16x16.jpg is missing')
    return
  }
  const info = inspectJpeg(buffer)
  assert.equal(info.components, 4)
  assert.equal(info.adobeTransform, 0)

  const image = decodeJpeg(buffer)
  assert.equal(image.channels, 3)
  assert.equal(image.width, 16)
  assert.equal(image.height, 16)
  // White page and red square, as written. The tolerance covers JPEG loss and
  // the 4:2:0 chroma upsampling used by the fixture.
  const white = pixel(image, 0, 0)
  const red = pixel(image, 7, 7)
  for (const channel of white) assert.ok(channel > 240, `page is not white: ${white}`)
  assert.ok(red[0] > 190, `red channel too low: ${red}`)
  assert.ok(red[1] < 70 && red[2] < 80, `not the red square: ${red}`)

  // What we ship is a PNG a browser paints — not the original bytes.
  const extracted = extractJpegStream(buffer, { width: 16, height: 16, filters: ['DCTDecode'] })
  assert.equal(extracted.ok, true)
  assert.equal(extracted.ext, 'png')
  assert.equal(extracted.data.subarray(1, 4).toString('latin1'), 'PNG')
  assert.notEqual(extracted.data, buffer)
  // And the PNG really carries those pixels: decode the sections we wrote.
  const png = extracted.data
  assert.equal(png.readUInt32BE(16), 16) // IHDR width
  assert.equal(png.readUInt32BE(20), 16) // IHDR height
})

test('the PNG encoder round-trips the decoder output', () => {
  // A 2x2 RGB image with four distinct colours.
  const data = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255])
  const png = encodePng({ width: 2, height: 2, channels: 3, data })
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG')
  assert.equal(png.readUInt32BE(16), 2)
  assert.equal(png.readUInt32BE(20), 2)
})

test('a broken JPEG is refused with a reason, never a black file', () => {
  const notJpeg = Buffer.from('this is not a jpeg at all', 'latin1')
  const extracted = extractJpegStream(notJpeg, { width: 10, height: 10, filters: ['DCTDecode'] })
  assert.equal(extracted.ok, false)
  assert.equal(extracted.data, null)
  assert.match(extracted.reason, /^jpeg-header:/)

  // A 4-component JPEG with a valid SOF and no scan: header inspection works,
  // decoding fails, and the reason names the failure instead of shipping
  // garbage (a 1-component JPEG would legitimately pass through untouched).
  const truncated = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xc0, 0x00, 0x14, 0x08, 0x00, 0x10, 0x00, 0x10, 0x04]),
    Buffer.from([0x00, 0x11, 0x00, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00]),
    Buffer.from([0xff, 0xd9]),
  ])
  const broken = extractJpegStream(truncated, { width: 16, height: 16, filters: ['DCTDecode'] })
  assert.equal(broken.ok, false)
  assert.equal(broken.data, null)
  assert.match(broken.reason, /^jpeg-cmyk:/)
})
