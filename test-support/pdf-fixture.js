/**
 * Test helper: build small, valid PDFs byte by byte.
 *
 * Two fixtures live here, both written out as real PDF files (header, objects,
 * xref table, trailer) so the extractor is exercised on the same structure it
 * meets in the wild:
 *
 *  - `buildOrderFixturePdf()` — text, a Flate RGB figure, a formula set in a
 *    CID font named `CambriaMath` **without** `/ToUnicode`, an undecodable
 *    JBIG2 figure, then more text. It pins the placeholder order.
 *  - `buildScannedFixturePdf()` — pages that are nothing but one image each,
 *    which must come back as `scanned: true` with no text.
 *
 * @module study-notes/test-support/pdf-fixture
 */

import zlib from 'node:zlib'

import { encodePng } from '../src/ingest/pdf/png.js'

/**
 * Assemble objects into a PDF file.
 *
 * @param {(string|{ dict: string, stream: Buffer })[]} objects Object bodies,
 *   1-based in the order given.
 * @param {string} trailerExtra Extra trailer entries (e.g. `/Info 12 0 R`).
 * @returns {Buffer}
 */
export function buildPdf(objects, trailerExtra = '') {
  const parts = []
  let offset = 0
  const push = (chunk) => {
    parts.push(chunk)
    offset += chunk.length
  }
  push(Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1'))

  const offsets = [0]
  objects.forEach((body, index) => {
    offsets.push(offset)
    const number = index + 1
    if (typeof body === 'string') {
      push(Buffer.from(`${number} 0 obj\n${body}\nendobj\n`, 'latin1'))
      return
    }
    const { dict, stream } = body
    push(Buffer.from(`${number} 0 obj\n${dict}\nstream\n`, 'latin1'))
    push(stream)
    push(Buffer.from('\nendstream\nendobj\n', 'latin1'))
  })

  const xrefOffset = offset
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailerExtra}>>\nstartxref\n${xrefOffset}\n%%EOF\n`
  push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(parts)
}

/**
 * A 2x2 RGB image as raw samples, Flate-compressed (the form a PDF stores
 * screenshots in).
 *
 * @returns {{ dict: string, stream: Buffer }}
 */
function flateImage() {
  const samples = Buffer.from([
    255, 0, 0, 0, 255, 0,
    0, 0, 255, 255, 255, 255,
  ])
  const stream = zlib.deflateSync(samples)
  return {
    dict: `<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${stream.length} >>`,
    stream,
  }
}

/**
 * A tiny but **real** 8x8 JPEG (baseline, 3 components, uniform light grey).
 *
 * It has to be a genuine JPEG, not just `FFD8 ... FFD9` padding: the extractor
 * inspects the header to decide whether the bytes are something a browser can
 * paint, and refuses 4-component (CMYK/YCCK) JPEGs by decoding them. A fake
 * header would be refused — correctly — and the fixtures that rely on a
 * `DCTDecode` figure passing through would become meaningless.
 *
 * Generated once with Pillow (`Image.new('RGB', (8, 8), (240, 240, 240))`).
 */
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKVgA//Z',
  'base64',
)

/**
 * A JPEG-pass-through image (`DCTDecode`, 3 components) served as `.jpg`.
 *
 * @returns {{ dict: string, stream: Buffer }}
 */
export function dctImage() {
  const stream = TINY_JPEG
  return {
    dict: `<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${stream.length} >>`,
    stream,
  }
}

/** An image whose compression we cannot undo (the JBIG2 case in real scans). */
function jbig2Image() {
  const stream = Buffer.from([0x97, 0x4a, 0x42, 0x32, 0x0d, 0x0a, 0x1a, 0x0a])
  return {
    dict: `<< /Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /JBIG2Decode /Length ${stream.length} >>`,
    stream,
  }
}

/**
 * The order fixture: text -> figure -> formula -> text -> undecodable figure.
 *
 * @returns {Buffer}
 */
export function buildOrderFixturePdf() {
  const content = [
    'BT /F1 18 Tf 50 700 Td (Speed formula) Tj ET',
    'q 100 0 0 100 50 600 cm /Im1 Do Q',
    'BT /F2 14 Tf 50 500 Td <000100020003> Tj ET',
    'BT /F1 14 Tf 50 450 Td (end of page) Tj ET',
    'q 80 0 0 80 50 300 cm /Im2 Do Q',
  ].join('\n')
  const contentStream = zlib.deflateSync(Buffer.from(content, 'latin1'))

  return buildPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] '
      + '/Resources << /Font << /F1 5 0 R /F2 6 0 R >> /XObject << /Im1 8 0 R /Im2 9 0 R >> >> '
      + '/Contents 10 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] '
      + '/Resources << /XObject << /Im1 8 0 R >> >> /Contents 11 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    // Type0 + Identity-H, no /ToUnicode: glyph ids mean nothing without the
    // embedded font program, which is exactly the case `[公式]` exists for.
    '<< /Type /Font /Subtype /Type0 /BaseFont /CambriaMath /Encoding /Identity-H /DescendantFonts [7 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /CambriaMath '
      + '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>',
    flateImage(),
    jbig2Image(),
    { dict: `<< /Filter /FlateDecode /Length ${contentStream.length} >>`, stream: contentStream },
    {
      dict: `<< /Filter /FlateDecode /Length ${zlib.deflateSync(Buffer.from('q 100 0 0 100 50 600 cm /Im1 Do Q', 'latin1')).length} >>`,
      stream: zlib.deflateSync(Buffer.from('q 100 0 0 100 50 600 cm /Im1 Do Q', 'latin1')),
    },
  ])
}

/**
 * A "scanned" fixture: every page is one DCT image and no text at all.
 *
 * @param {number} [pageCount]
 * @returns {Buffer}
 */
export function buildScannedFixturePdf(pageCount = 3) {
  const image = dctImage()
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
  ]
  const kids = []
  // Object numbering: 1 catalog, 2 pages, 3 image, then page/content pairs.
  for (let i = 0; i < pageCount; i += 1) kids.push(`${4 + i * 2} 0 R`)
  objects.push(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>`)
  objects.push(image)
  for (let i = 0; i < pageCount; i += 1) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    )
    const content = zlib.deflateSync(Buffer.from('q 595 0 0 842 0 0 cm /Im1 Do Q', 'latin1'))
    objects.push({ dict: `<< /Filter /FlateDecode /Length ${content.length} >>`, stream: content })
  }
  return buildPdf(objects)
}

/**
 * A 4x4 PNG, used as the embedded figure in the PPTX/EPUB fixtures.
 *
 * @returns {Buffer}
 */
export function tinyPng() {
  return encodePng({ width: 4, height: 4, channels: 3, data: Buffer.alloc(4 * 4 * 3, 0x80) })
}
