/**
 * Locate a quote inside a page/paragraph range — the only way a `range` note
 * finds its text.
 *
 * Why this exists: the user asked for "xx 段的 xx 内容给我做 note" (2026-11-08),
 * i.e. the model resolves the spot itself instead of the user framing a
 * selection. The model is allowed to be wrong about *where* the text is, so the
 * contract is: **the quote must be found verbatim** (whitespace-insensitive)
 * inside the range it named. If it is not, this module explains what it found
 * instead and the caller refuses to write anything — no "close enough"
 * paragraph ever becomes a note.
 *
 * What is deliberately absent: no chapter/heading parsing, no table of
 * contents, no fuzzy gap-filling. A fuzzy match is only used to *describe* the
 * miss ("最接近的是 P.44 第 2 段…"), never to produce a body.
 *
 * ## Paragraph unit
 *
 * A **paragraph** is a run of one or more extracted lines on one page, merged
 * until a sentence-ending mark — the extractor's line breaks are text-matrix
 * boundaries, not layout (README §6.10), so on a real textbook one visual
 * paragraph arrives as several short lines (measured on 人教五•四学制数学八年级
 * 下册 P.44: 111 lines that are really a handful of paragraphs). A new paragraph
 * also starts at a list marker (`①②`, `1.`, `一、`, `例`, `习题`…), so a numbered
 * exercise does not get glued to the sentence above it.
 *
 * That merged unit is what "P.44 第 2 段" means here, and it is the same idea as
 * the reading page's block numbers (`paraStart`/`paraEnd` on notes). No chapter,
 * heading or table-of-contents parsing happens anywhere.
 *
 * @module study-notes/quote-locate
 */

/** Quotes shorter than this are refused: they match everywhere. */
export const MIN_QUOTE_CHARS = 4

/** Longest single paragraph we will put into a note body without warning. */
export const PARAGRAPH_PREVIEW_CHARS = 60

/**
 * A line ending with one of these closes a paragraph.
 *
 * Both the CJK full stop `。` and the fullwidth `．` are listed: textbooks set
 * exercise numbering with the latter (`…的长．２．已知…`), and without it two
 * exercises would be merged into one paragraph.
 */
const SENTENCE_END = /[。．！？；：.!?;:]$/

/**
 * A line starting with one of these opens a new paragraph even mid-sentence.
 *
 * Covers `①②`, `1.` / `1、` / `(1)` / `（1）`, fullwidth `１．`, `一、`, `例`,
 * `习题`, `练习`, `探究`, `思考`, `注：`.
 */
const ONLY_MARKER = /^(?:[①-⑳]|[0-9０-９]{1,2}[、.．)）]|[一二三四五六七八九十]+[、.．])$/

const LIST_START = /^(?:[①-⑳]|[0-9０-９]{1,2}[、.．)）]|\([0-9０-９]{1,2}\)|（[0-9０-９]{1,2}）|[一二三四五六七八九十]+[、.．]|例\s*[0-9０-９]*|习题|练习|探究|思考|注[:：])/

/**
 * Split one page's extracted text into its raw non-empty lines.
 *
 * @param {string} pageText
 * @returns {{ index: number, text: string }[]} 1-based line numbers.
 */
export function splitParagraphs(pageText) {
  return String(pageText ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((text, offset) => ({ index: offset + 1, text }))
}

/**
 * One page's paragraphs: consecutive lines merged until a sentence ends.
 *
 * This is the unit a reader sees ("P.44 第 2 段"), and the unit a range note
 * anchors to.
 *
 * @param {string} pageText
 * @returns {{ index: number, text: string }[]} 1-based paragraph numbers.
 */
export function pageParagraphs(pageText) {
  const merged = []
  for (const line of splitParagraphs(pageText)) {
    const previous = merged[merged.length - 1]
    const startsNew = LIST_START.test(line.text)
    if (previous !== undefined && !SENTENCE_END.test(previous.text) && !startsNew) {
      previous.text += line.text
      continue
    }
    merged.push({ index: merged.length + 1, text: line.text })
  }
  // A line that is nothing but an exercise number (`１．`, `②`) is a numbering
  // artifact: glue it to the paragraph it numbers so "第 N 段" never means "the
  // digit 2".
  const cleaned = []
  let pending = ''
  for (const paragraph of merged) {
    if (ONLY_MARKER.test(paragraph.text)) {
      // Remember the number and prefix it to the paragraph it labels.
      pending += paragraph.text
      continue
    }
    cleaned.push({ text: pending + paragraph.text })
    pending = ''
  }
  if (pending !== '') {
    // A trailing number with nothing after it belongs to what came before.
    if (cleaned.length > 0) cleaned[cleaned.length - 1].text += pending
    else cleaned.push({ text: pending })
  }
  return cleaned.map((paragraph, offset) => ({ index: offset + 1, text: paragraph.text }))
}

const IGNORED_IN_QUOTE = /\[(?:图|公式|\?)\]|\s+/g

/**
 * Normalise text for matching: drop the three placeholders (they are position
 * markers, not content) and all whitespace.
 *
 * Whitespace-insensitive matching is what lets a quote copied out of the reader
 * (which re-wraps lines) still match the parser's line breaks.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeForMatch(text) {
  return String(text ?? '').replace(IGNORED_IN_QUOTE, '')
}

/**
 * Where a quote lives, or why it could not be placed.
 *
 * @typedef {object} LocateOk
 * @property {true} ok
 * @property {number} page
 * @property {number} pageEnd
 * @property {number} paraStart Paragraph number on `page`.
 * @property {number} paraEnd Paragraph number on `pageEnd`.
 * @property {string} body The paragraphs the quote sits in, verbatim.
 * @property {string} quote The caller's quote, unchanged.
 * @property {string} matchedQuote The exact span from the extracted text.
 * @property {number} chars
 * @property {string} where `P.44 第 2 段` for the model to echo.
 *
 * @typedef {object} LocateFail
 * @property {false} ok
 * @property {string} code
 * @property {string} message
 * @property {object[]} [occurrences] Other places the quote was found.
 * @property {object|null} [nearest] The closest paragraph in the range.
 */

/**
 * Locate one quote inside one material's pages.
 *
 * @param {{ index: number, text: string }[]} pages Material payload pages.
 * @param {{ quote: string, page?: number|null, pageEnd?: number|null, paraStart?: number|null, paraEnd?: number|null }} input
 * @returns {LocateOk|LocateFail}
 */
export function locateQuote(pages, input) {
  const quote = typeof input.quote === 'string' ? input.quote : ''
  const wanted = normalizeForMatch(quote)
  if (wanted.length < MIN_QUOTE_CHARS) {
    return {
      ok: false,
      code: 'quote-too-short',
      message: `引文太短（去掉空白只有 ${wanted.length} 个字符，至少要 ${MIN_QUOTE_CHARS} 个）：短引文会命中一大片，定位就没有意义。`,
    }
  }

  const page = positive(input.page)
  const pageEnd = positive(input.pageEnd) ?? page
  const paraStart = positive(input.paraStart)
  const paraEnd = positive(input.paraEnd) ?? paraStart
  if (paraStart !== null && page !== null && pageEnd !== page) {
    return {
      ok: false,
      code: 'para-range-needs-single-page',
      message: '给了段落区间时请把页码范围限定在同一页（页 → 段落是页内编号，跨页的段落号没有共同刻度）。',
    }
  }

  const all = Array.isArray(pages) ? pages : []
  const inRange = all.filter((entry) => {
    if (page !== null && entry.index < page) return false
    if (pageEnd !== null && entry.index > pageEnd) return false
    return true
  })
  if (inRange.length === 0) {
    return {
      ok: false,
      code: 'page-out-of-range',
      message: `这本书没有你给的页码范围（P.${page ?? '?'}${pageEnd === page ? '' : `–${pageEnd ?? '?'}`}）；全书共 ${all.length} 页。`,
    }
  }

  // Paragraph stream for the range, with each paragraph's offset in it, so a
  // quote that spans paragraphs can be mapped back to paragraph numbers.
  const stream = []
  let text = ''
  for (const entry of inRange) {
    for (const paragraph of pageParagraphs(entry.text)) {
      const normalized = normalizeForMatch(paragraph.text)
      if (normalized === '') continue
      if (paraStart !== null && (paragraph.index < paraStart || paragraph.index > paraEnd)) continue
      const start = text.length
      text += normalized
      stream.push({
        page: entry.index,
        index: paragraph.index,
        text: paragraph.text,
        normalized,
        start,
        end: start + normalized.length,
      })
    }
  }
  if (stream.length === 0) {
    return {
      ok: false,
      code: 'range-empty',
      message: '你给的范围内没有可定位的段落（空页或段落号超出该页）。',
    }
  }

  const hits = []
  let from = 0
  while (from <= text.length) {
    const at = text.indexOf(wanted, from)
    if (at === -1) break
    hits.push(at)
    from = at + 1
  }

  if (hits.length === 0) return miss(all, { quote, wanted, page, pageEnd, stream })
  if (hits.length > 1) {
    const occurrences = hits.slice(0, 5).map((at) => describeHit(stream, at, wanted.length))
    return {
      ok: false,
      code: 'quote-ambiguous',
      message: `这段引文在你给的范围内出现了 ${hits.length} 次，不能替我挑一个：${occurrences.map((entry) => entry.where).join('、')}。把页码范围或段落号收窄一点。`,
      occurrences,
    }
  }

  const hit = describeHit(stream, hits[0], wanted.length)
  const body = paragraphsBetween(stream, hit.startParagraph, hit.endParagraph)
  return {
    ok: true,
    page: hit.page,
    pageEnd: hit.pageEnd,
    paraStart: hit.paraStart,
    paraEnd: hit.paraEnd,
    body,
    quote,
    matchedQuote: exactSpan(body, hits[0] - stream[hit.startParagraph].start, wanted.length),
    chars: body.length,
    where: hit.where,
  }
}

// The comparison ignores layout whitespace and extractor placeholders. Map
// the hit back to the original span so the caller's typing is never stored.
function exactSpan(body, offset, length) {
  let start = offset
  let end = offset + length
  for (const token of body.matchAll(IGNORED_IN_QUOTE)) {
    if (token.index >= end) break
    if (token.index <= start) start += token[0].length
    end += token[0].length
  }
  return body.slice(start, end)
}

/**
 * Describe where one hit sits: which page, which paragraph, and — for a quote
 * spanning paragraphs — the paragraph range.
 *
 * @param {any[]} stream
 * @param {number} at Offset of the hit in the stream.
 * @param {number} length Length of the normalised quote.
 * @returns {object}
 */
function describeHit(stream, at, length) {
  const endAt = at + length - 1
  const first = stream.find((paragraph) => paragraph.start <= at && paragraph.end > at)
  const last = stream.find((paragraph) => paragraph.start <= endAt && paragraph.end >= endAt) ?? first
  const startParagraph = first.index
  const endParagraph = last.index
  const where = first.page === last.page
    ? `P.${first.page} 第 ${startParagraph}${endParagraph === startParagraph ? '' : `–${endParagraph}`} 段`
    : `P.${first.page} 第 ${startParagraph} 段 → P.${last.page} 第 ${endParagraph} 段`
  return {
    page: first.page,
    pageEnd: last.page,
    paraStart: startParagraph,
    paraEnd: endParagraph,
    where,
    startParagraph: stream.indexOf(first),
    endParagraph: stream.indexOf(last),
  }
}

/**
 * Join the paragraphs between two stream positions, verbatim.
 *
 * @param {any[]} stream
 * @param {number} from
 * @param {number} to
 * @returns {string}
 */
function paragraphsBetween(stream, from, to) {
  return stream.slice(from, to + 1).map((paragraph) => paragraph.text).join('\n')
}

/**
 * Build the "where is it actually / what is closest" explanation for a miss.
 *
 * The quote is searched across the whole material as well: "it is on P.47, not
 * in your P.44–P.46" is the most useful thing to tell a model that picked the
 * wrong range.
 *
 * @param {any[]} allPages
 * @param {{ quote: string, wanted: string, page: number|null, pageEnd: number|null, stream: any[] }} context
 * @returns {LocateFail}
 */
function miss(allPages, context) {
  const elsewhere = []
  for (const entry of allPages) {
    for (const paragraph of pageParagraphs(entry.text)) {
      if (normalizeForMatch(paragraph.text).includes(context.wanted)) {
        elsewhere.push({ page: entry.index, para: paragraph.index, where: `P.${entry.index} 第 ${paragraph.index} 段` })
      }
    }
  }
  if (elsewhere.length > 0) {
    return {
      ok: false,
      code: 'quote-outside-range',
      message: `你给的 P.${context.page ?? '?'}${context.pageEnd === null || context.pageEnd === context.page ? '' : `–${context.pageEnd}`} 里没有这段引文；它在 ${elsewhere.slice(0, 3).map((entry) => entry.where).join('、')}。要么改页码范围，要么确认引文。`,
      occurrences: elsewhere.slice(0, 5),
      nearest: null,
    }
  }

  const nearest = closestParagraph(context.stream, context.wanted)
  if (nearest === null) {
    return {
      ok: false,
      code: 'quote-not-found',
      message: `你给的范围内没有找到这段引文，也没有可比的段落（范围内只有 ${context.stream.length} 段）。`,
      nearest: null,
    }
  }
  return {
    ok: false,
    code: 'quote-not-found',
    message: `该范围内没找到这段引文；最接近的是 ${nearest.where}：「${nearest.preview}」（相似度 ${Math.round(nearest.similarity * 100)}%）。不会拿它替你落库——请核对引文或改用段落号。`,
    nearest,
  }
}

/**
 * The paragraph in the range sharing the longest contiguous run with the quote.
 *
 * Used only in the error message; never as a body.
 *
 * @param {any[]} stream
 * @param {string} wanted
 * @returns {{ where: string, preview: string, similarity: number } | null}
 */
function closestParagraph(stream, wanted) {
  let best = null
  for (const paragraph of stream) {
    const shared = longestCommonRun(paragraph.normalized, wanted)
    const similarity = wanted.length === 0 ? 0 : shared / wanted.length
    if (best === null || similarity > best.similarity) {
      best = {
        page: paragraph.page,
        para: paragraph.index,
        where: `P.${paragraph.page} 第 ${paragraph.index} 段`,
        preview: paragraph.text.length <= PARAGRAPH_PREVIEW_CHARS
          ? paragraph.text
          : `${paragraph.text.slice(0, PARAGRAPH_PREVIEW_CHARS)}…`,
        similarity,
      }
    }
  }
  return best
}

/**
 * Length of the longest common contiguous substring, capped so a long paragraph
 * cannot make the O(n·m) table expensive.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function longestCommonRun(a, b) {
  const left = a.slice(0, 400)
  const right = b.slice(0, 400)
  let best = 0
  const previous = new Array(right.length + 1).fill(0)
  for (let i = 1; i <= left.length; i += 1) {
    const current = new Array(right.length + 1).fill(0)
    for (let j = 1; j <= right.length; j += 1) {
      if (left[i - 1] === right[j - 1]) {
        current[j] = previous[j - 1] + 1
        if (current[j] > best) best = current[j]
      }
    }
    for (let j = 0; j <= right.length; j += 1) previous[j] = current[j]
  }
  return best
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function positive(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : null
}
