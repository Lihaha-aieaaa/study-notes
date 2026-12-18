/** Shared literal matching. No DOM, Host services or storage. */
export function normalizeSearchText(value) {
  return String(value ?? '').normalize('NFKC').replace(/\u00ad/g, '').replace(/\s+/gu, ' ').trim()
}

export function findSearchMatches(value, query) {
  const text = normalizeSearchText(value)
  const needle = normalizeSearchText(query)
  if (!needle) return { text, matches: [] }
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  return { text, matches: [...text.matchAll(pattern)].map(match => ({
    start: match.index, end: match.index + match[0].length, match: match[0],
  })) }
}

/** Map one normalized match back to original text nodes, including ligatures. */
export function mapSearchHit(fragments, query, occurrence) {
  if (!Number.isInteger(occurrence) || occurrence < 0) return null
  const offsets = []
  let text = ''
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  for (const [index, fragment] of fragments.entries()) {
    for (const item of graphemes.segment(fragment)) {
      for (const char of item.segment.normalize('NFKC').replace(/\u00ad/g, '')) {
        const space = /\s/u.test(char)
        if (space && (text === '' || text.endsWith(' '))) continue
        const normalized = space ? ' ' : char
        text += normalized
        for (let i = 0; i < normalized.length; i++) offsets.push({ index, start: item.index, end: item.index + item.segment.length })
      }
    }
  }
  const match = findSearchMatches(text, query).matches[occurrence]
  if (!match) return null
  const segments = []
  for (const offset of offsets.slice(match.start, match.end)) {
    const previous = segments.at(-1)
    if (previous?.index === offset.index) previous.end = offset.end
    else segments.push({ ...offset })
  }
  return segments
}
