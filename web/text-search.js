/** Shared literal matching. No DOM, Host services or storage. */
export function normalizeSearchText(value) {
  return String(value ?? '').normalize('NFKC').replace(/\u00ad/g, '').replace(/\s+/gu, ' ').trim()
}

function literalMatches(text, query) {
  const needle = normalizeSearchText(query)
  if (!needle) return []
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  return text.matchAll(pattern)
}

export function findSearchMatches(value, query) {
  const text = normalizeSearchText(value)
  return { text, matches: Array.from(literalMatches(text, query), match => ({
    start: match.index, end: match.index + match[0].length, match: match[0],
  })) }
}

/** Map one normalized match back to original text nodes, including ligatures. */
export function mapSearchHit(fragments, query, occurrence) {
  if (!Number.isInteger(occurrence) || occurrence < 0) return null
  const source = fragments.join('')
  for (const match of literalMatches(normalizeSearchText(source), query)) {
    if (occurrence-- !== 0) continue
    // Measure both sides in decomposed units. NFKC can compose characters
    // across source boundaries (e.g. ㄱ + ㅏ → 가), changing the offset.
    const start = match.input.slice(0, match.index).normalize('NFD').length
    return sourceRanges(fragments, source, start, start + match[0].normalize('NFD').length)
  }
  return null
}

function sourceRanges(fragments, source, start, end) {
  // A text node can end in the middle of a grapheme. Segment the joined text,
  // then split only the requested hit back into DOM ranges (UTF-16 offsets).
  const ranges = []
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  let position = 0, skipSpace = true
  let index = 0, base = 0
  for (const item of graphemes.segment(source)) {
    const before = position
    for (const char of item.segment.normalize('NFKD')) {
      if (char === '\u00ad') continue
      const space = /\s/u.test(char)
      if (!space || !skipSpace) position += char.length
      skipSpace = space
    }
    if (position <= start || position === before) continue
    const limit = item.index + item.segment.length
    while (base < limit) {
      const next = base + fragments[index].length
      if (next > item.index && next > base) {
        const previous = ranges.at(-1)
        const stop = Math.min(limit, next) - base
        if (previous?.index === index) previous.end = stop
        else ranges.push({ index, start: Math.max(0, item.index - base), end: stop })
      }
      if (next >= limit) break
      base = next
      index++
    }
    if (position >= end) return ranges
  }
  return null
}
