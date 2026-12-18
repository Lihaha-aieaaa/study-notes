/**
 * PDF -> pages, figures, per-page statistics.
 *
 * This is the thin layer above `document.js` / `content.js` that turns the
 * object model into the same page record a PPTX or EPUB produces, so the ingest
 * cache and the reader do not care which format a book came from.
 *
 * @module study-notes/ingest/pdf
 */

import { extractPageContent } from './content.js'
import { PdfDocument, PdfError } from './document.js'
import { stringValue } from './lexer.js'

/**
 * @typedef {object} ExtractedPage
 * @property {number} index 1-based.
 * @property {string} name
 * @property {string} text
 * @property {number} chars
 * @property {{ image: number, formula: number, unmapped: number }} placeholders
 * @property {{ label: string, offset: number, ok: boolean, ext: string|null, data: Buffer|null, reason: string|null }[]} images
 */

/**
 * Extract a whole PDF.
 *
 * @param {Buffer} buffer
 * @returns {{ pages: ExtractedPage[], title: string|null, warnings: string[], pageCount: number }}
 */
export function extractPdf(buffer) {
  const doc = PdfDocument.load(buffer)
  const warnings = [...doc.warnings]
  const pages = []
  for (const [index, page] of doc.pages.entries()) {
    const content = extractPageContent(doc, page)
    pages.push({
      index: index + 1,
      name: `第 ${index + 1} 页`,
      text: content.text,
      chars: content.chars,
      placeholders: content.placeholders,
      images: content.images.map((image) => ({
        label: image.label,
        offset: image.offset,
        ok: image.ok,
        ext: image.ext,
        data: image.data,
        reason: image.reason,
      })),
      unmappedFonts: content.unmappedFonts,
      droppedDecorations: content.droppedDecorations,
      droppedDecorationChars: content.droppedDecorationChars,
    })
  }
  const title = documentTitle(doc)
  if (pages.every((page) => page.chars === 0)) {
    warnings.push('pdf: no text found on any page — likely a scanned book (image-only pages)')
  }
  return { pages, title, warnings, pageCount: pages.length }
}

/**
 * `/Title` from the document information dictionary, when there is one.
 *
 * @param {PdfDocument} doc
 * @returns {string|null}
 */
function documentTitle(doc) {
  for (const [, entry] of doc.objects) {
    const value = entry.value
    if (!(value instanceof Map)) continue
    const title = stringValue(value.get('Title'))
    if (typeof title !== 'string' || title === '') continue
    const decoded = decodeTextString(title).trim()
    if (decoded !== '') return decoded
  }
  return null
}

/**
 * PDF text strings are either PDFDocEncoding (≈ Latin-1) or UTF-16BE with a
 * BOM. Both occur in textbook metadata.
 *
 * @param {string} raw latin1 string.
 * @returns {string}
 */
export function decodeTextString(raw) {
  if (raw.charCodeAt(0) === 0xfe && raw.charCodeAt(1) === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < raw.length; i += 2) {
      out += String.fromCharCode((raw.charCodeAt(i) << 8) | raw.charCodeAt(i + 1))
    }
    return out
  }
  return raw
}

/** Re-exported so callers can catch the specific failure. */
export { PdfError }
