/**
 * Locate a unique quote in the PDF.js text layer. Whitespace may differ
 * between DOM selection, text runs and line breaks. Keep offsets in the
 * original UTF-16 text nodes so the caller can draw actual Range bounds.
 */
export function findPdfExcerpt(fragments, quote) {
  const needle = quote.replace(/\s/g, '')
  if (needle === '') return null

  const runs = []
  let text = ''
  for (const [index, fragment] of fragments.entries()) {
    const offsets = []
    const start = text.length
    for (const match of fragment.matchAll(/\S/g)) {
      text += match[0]
      offsets.push(match.index)
    }
    if (offsets.length > 0) runs.push({ index, start, offsets })
  }
  const start = text.indexOf(needle)
  if (start < 0 || text.indexOf(needle, start + 1) >= 0) return null
  const end = start + needle.length
  const segments = []
  for (const run of runs) {
    const first = Math.max(start - run.start, 0)
    const last = Math.min(end - run.start, run.offsets.length) - 1
    if (first <= last) segments.push({ index: run.index, start: run.offsets[first], end: run.offsets[last] + 1 })
  }
  return segments
}

export function paintPdfExcerpt(layer, overlay, quote) {
  const doc = layer.ownerDocument
  const walker = doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
  const nodes = []
  while (walker.nextNode()) nodes.push(walker.currentNode)

  const segments = findPdfExcerpt(nodes.map((node) => node.data), quote)
  if (segments === null) return null
  const frame = overlay.getBoundingClientRect()
  if (frame.width === 0 || frame.height === 0) return null

  const range = doc.createRange()
  const marks = doc.createDocumentFragment()
  for (const { index, start, end } of segments) {
    range.setStart(nodes[index], start)
    range.setEnd(nodes[index], end)
    for (const rect of range.getClientRects()) {
      if (rect.width === 0 || rect.height === 0) continue
      const mark = doc.createElement('span')
      mark.dataset.pdfExcerptHit = ''
      mark.style.left = `${(rect.left - frame.left) / frame.width * 100}%`
      mark.style.top = `${(rect.top - frame.top) / frame.height * 100}%`
      mark.style.width = `${rect.width / frame.width * 100}%`
      mark.style.height = `${rect.height / frame.height * 100}%`
      marks.append(mark)
    }
  }
  overlay.replaceChildren(marks)
  return overlay.firstElementChild
}
