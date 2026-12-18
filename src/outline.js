/**
 * The book outline: 书 → 章 → 节, parsed from the pages the ingest layer
 * already extracted.
 *
 * Why parse instead of storing a second table: the chapter/section structure is
 * *in* the text ("第二十四章 / 勾股定理 / 24.1 勾股定理"), and the parse cache
 * already holds that text. A second outline table would be a second source of
 * truth that silently goes stale when a book is re-parsed.
 *
 * What it must get right (t8 acceptance):
 * - **Every chapter and section the book actually has**, including ones with no
 *   notes — the chapter graph's whole value is showing gaps.
 * - **No table-of-contents ghosts**: the 目录 pages repeat every heading with a
 *   page number next to it. Treating those as real would put chapters on the
 *   wrong pages and invent sections before the book starts.
 * - **Stable page ranges**: a section owns `[page, nextSectionPage - 1]`, so a
 *   note's `source.page` lands in exactly one section.
 *
 * The parser is deterministic and dependency-free: same pages in, same outline
 * out.
 *
 * @module study-notes/outline
 */

/** Full-width digits/punctuation that Chinese textbooks actually use. */
const FULL_WIDTH = {
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4',
  '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
  '．': '.', '％': '%', '－': '-', '〜': '~',
}

/** `第二十四章` / `第十章`. */
const CHAPTER_LINE = /^第\s*([一二三四五六七八九十百零]+)\s*章\s*(.*)$/

/** `24.1` / `24．1 勾股定理`. */
const SECTION_LINE = /^(\d{1,2})\s*[.．]\s*(\d{1,2})\s*(.*)$/

/** A line that is only a page number (TOC entry tail). */
const PAGE_NUMBER_LINE = /^\d{1,3}$/

/**
 * Build the outline of one book.
 *
 * @param {any[]} pages Pages from `ingestMaterial()` (`{index, text}`).
 * @param {{ title?: string|null, materialId?: string }} [meta]
 * @returns {{
 *   materialId: string|null,
 *   title: string|null,
 *   chapters: {
 *     id: string, number: string, title: string, page: number, pageEnd: number,
 *     sections: { id: string, number: string, title: string, page: number, pageEnd: number, empty: boolean }[],
 *   }[],
 *   pageCount: number,
 *   tocPages: number[],
 * }}
 */
export function buildOutline(pages, meta = {}) {
  const list = Array.isArray(pages) ? pages : []
  const materialId = typeof meta.materialId === 'string' ? meta.materialId : null
  const title = typeof meta.title === 'string' && meta.title !== '' ? meta.title : null
  const pageCount = list.reduce((max, page) => Math.max(max, Number(page.index) || 0), 0)

  const tocPages = list.filter((page) => isTocPage(page.text)).map((page) => Number(page.index))
  const toc = new Set(tocPages)

  /** @type {{ number: string, title: string, page: number, sections: { number: string, title: string, page: number }[] }[]} */
  const chapters = []
  const chapterByNumber = new Map()
  const seenSections = new Set()

  for (const page of [...list].sort((a, b) => Number(a.index) - Number(b.index))) {
    const index = Number(page.index)
    if (!Number.isFinite(index) || toc.has(index)) continue
    const lines = headingLines(page.text)
    for (let position = 0; position < lines.length; position += 1) {
      const line = lines[position]
      const chapterMatch = line.match(CHAPTER_LINE)
      if (chapterMatch !== null) {
        const number = chapterMatch[1]
        if (chapterByNumber.has(number)) continue
        const chapter = {
          number,
          title: cleanTitle(chapterMatch[2]) || cleanTitle(lines[position + 1] ?? '') || `第${number}章`,
          page: index,
          sections: [],
        }
        chapters.push(chapter)
        chapterByNumber.set(number, chapter)
        continue
      }
      const sectionMatch = line.match(SECTION_LINE)
      if (sectionMatch === null) continue
      const number = `${sectionMatch[1]}.${sectionMatch[2]}`
      if (seenSections.has(number)) continue
      // A section before any chapter heading has no home; that is a book-level
      // oddity, not something to invent a chapter for.
      const chapter = chapters[chapters.length - 1]
      if (chapter === undefined) continue
      // A section belongs to *this* chapter: "24.x" only inside 第二十四章.
      // Without this, every decimal in the body ("0.5", "2.2") becomes a
      // section, which is exactly the noise this view must not show.
      const prefix = chineseToInt(chapter.number)
      if (prefix !== null && Number(sectionMatch[1]) !== prefix) continue
      const sectionTitle = cleanTitle(sectionMatch[3]) || cleanTitle(lines[position + 1] ?? '') || number
      // A heading needs a title that reads; a bare number is a decimal in the
      // text, not a section name.
      if ((sectionTitle.match(/[\u4e00-\u9fff]/g) ?? []).length < 2) continue
      chapter.sections.push({ number, title: sectionTitle, page: index })
      seenSections.add(number)
    }
  }

  // Page ranges: a section owns up to the next section (inside the chapter) or
  // the next chapter; a chapter owns up to the next chapter.
  for (let chapterIndex = 0; chapterIndex < chapters.length; chapterIndex += 1) {
    const chapter = chapters[chapterIndex]
    const nextChapter = chapters[chapterIndex + 1]
    chapter.pageEnd = nextChapter === undefined ? Math.max(chapter.page, pageCount) : Math.max(chapter.page, nextChapter.page - 1)
    for (let sectionIndex = 0; sectionIndex < chapter.sections.length; sectionIndex += 1) {
      const section = chapter.sections[sectionIndex]
      const next = chapter.sections[sectionIndex + 1]
      section.pageEnd = next === undefined ? chapter.pageEnd : Math.max(section.page, next.page - 1)
    }
  }

  return {
    materialId,
    title,
    pageCount,
    tocPages,
    chapters: chapters.map((chapter) => ({
      id: `${materialId ?? 'book'}:ch:${chapter.number}`,
      number: chapter.number,
      title: chapter.title,
      page: chapter.page,
      pageEnd: chapter.pageEnd,
      sections: chapter.sections.map((section) => ({
        id: `${materialId ?? 'book'}:sec:${section.number}`,
        number: section.number,
        title: section.title,
        page: section.page,
        pageEnd: section.pageEnd,
        empty: true, // filled in by the view builder, which knows the notes
      })),
    })),
  }
}

/**
 * Which chapter/section a page belongs to.
 *
 * @param {ReturnType<typeof buildOutline>} outline
 * @param {number|null|undefined} page
 * @returns {{ chapter: object|null, section: object|null }}
 */
export function locatePage(outline, page) {
  const number = Number(page)
  if (!Number.isFinite(number) || number <= 0 || outline === null || outline === undefined) {
    return { chapter: null, section: null }
  }
  for (const chapter of outline.chapters ?? []) {
    if (number < chapter.page || number > chapter.pageEnd) continue
    const section = (chapter.sections ?? []).find((entry) => number >= entry.page && number <= entry.pageEnd) ?? null
    return { chapter, section }
  }
  return { chapter: null, section: null }
}

/**
 * A 目录 page: "目 / 录" as its own lines, or a page whose lines are mostly
 * headings followed by page numbers.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isTocPage(text) {
  const lines = headingLines(text)
  if (lines.length === 0) return false
  if (lines.some((line) => line === '目' || line === '录') || lines.join('').includes('目录')) return true
  // A 目录 entry is *a heading followed by the page it starts on*: "24.1 /
  // 勾股定理 / 2". Counting those pairs (rather than "how many lines look like
  // headings") keeps body pages out: there, a stray "2.2" is followed by a
  // symbol or prose, never by a bare page number.
  let entries = 0
  let chapterHeadings = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const isChapter = CHAPTER_LINE.test(line)
    if (!isChapter && !SECTION_LINE.test(line)) continue
    if (isChapter) chapterHeadings += 1
    if (lines.slice(index + 1, index + 3).some((next) => PAGE_NUMBER_LINE.test(next))) entries += 1
  }
  // Two chapter headings + their page numbers on one page is a 目录, not a body
  // page: a body page has at most one chapter heading, and its decimals are
  // never followed by a bare page number.
  return chapterHeadings >= 2 && entries >= 3
}

/**
 * `二十四` → 24. Returns null when the numeral is not one we understand.
 *
 * @param {string} text
 * @returns {number|null}
 */
export function chineseToInt(text) {
  const digits = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  const value = String(text ?? '').trim()
  if (value === '') return null
  if (value === '十') return 10
  const hundred = value.match(/^([一二三四五六七八九])百$/)
  if (hundred !== null) return digits[hundred[1]] * 100
  const tens = value.match(/^([一二三四五六七八九]?)十([一二三四五六七八九])?$/)
  if (tens !== null) {
    const ten = tens[1] === '' ? 1 : digits[tens[1]]
    const unit = tens[2] === undefined ? 0 : digits[tens[2]]
    return ten * 10 + unit
  }
  if (value.length === 1) return digits[value] ?? null
  return null
}

/**
 * Lines worth looking at: placeholders stripped, decorative glyph runs dropped.
 *
 * The extractor emits page headers like `!"#$%&'()*`; a line made only of
 * punctuation is noise, not a heading.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function headingLines(text) {
  return String(text ?? '')
    .replace(/\[(图|公式|\?)\]/g, '\n')
    .split(/\n+/)
    .map((line) => normalize(line).trim())
    .filter((line) => line !== '')
    .filter((line) => {
      const cjk = (line.match(/[\u4e00-\u9fff]/g) ?? []).length
      const lettersOrDigits = (line.match(/[0-9A-Za-z]/g) ?? []).length
      // Drop pure decoration (`!"#$%&'()*`), keep anything that reads.
      return cjk > 0 || lettersOrDigits > 0
    })
}

/**
 * @param {string} line
 * @returns {string}
 */
function normalize(line) {
  let out = ''
  for (const char of String(line)) out += FULL_WIDTH[char] ?? char
  return out.replace(/\s+/g, ' ')
}

/**
 * @param {string} value
 * @returns {string}
 */
function cleanTitle(value) {
  return String(value ?? '')
    .replace(/\s*\d{1,3}\s*$/, '') // trailing page number from a TOC entry
    .replace(/^[·．.\s]+/, '')
    .trim()
}
