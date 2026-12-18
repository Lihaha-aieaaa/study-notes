import { mapSearchHit } from './text-search.js'

/** Draw one occurrence over rendered text without editing the text/selection. */
export function paintSearchHit(layer, overlay, hit) {
  overlay.replaceChildren()
  if (!hit) return null
  const doc = layer.ownerDocument
  const walker = doc.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  const nodes = [], fragments = []
  let previousBlock = null
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (node.nodeType === 1) {
      if (node.tagName === 'BR') { nodes.push(null); fragments.push('\n') }
      continue
    }
    if (node.parentElement?.closest('.sn-search-highlight, .pagemark, .missing, .formula, figcaption, script, style')) {
      nodes.push(null); fragments.push('\n')
      continue
    }
    const block = node.parentElement?.closest('.block, [data-search-block]')
    if (block && previousBlock && block !== previousBlock) { nodes.push(null); fragments.push('\n') }
    if (block) previousBlock = block
    nodes.push(node); fragments.push(node.data)
  }
  const segments = mapSearchHit(fragments, hit.query, hit.occurrence)
  if (!segments) return null
  const frame = overlay.getBoundingClientRect()
  if (!frame.width || !frame.height) return null
  const marks = doc.createDocumentFragment()
  const range = doc.createRange()
  for (const { index, start, end } of segments) {
    if (!nodes[index]) continue
    range.setStart(nodes[index], start); range.setEnd(nodes[index], end)
    for (const rect of range.getClientRects()) {
      if (!rect.width || !rect.height) continue
      const mark = doc.createElement('span')
      mark.dataset.searchHighlightHit = ''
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
