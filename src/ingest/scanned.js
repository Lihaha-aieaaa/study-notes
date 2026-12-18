/**
 * "Is this a scanned book?" — the judgement the design doc demands.
 *
 * Rule (design doc §4.2): compute **characters per page** after parsing; when
 * the average falls below a threshold, the file is a scan — say so, do not hand
 * back a pile of blank pages as if parsing had succeeded.
 *
 * The threshold is a constant, not a magic number: a real textbook page carries
 * hundreds of characters, while an image-only page carries zero. 50 sits far
 * below any readable page and far above "the page number was OCR-able".
 *
 * What this function must never do is return `scanned: false` together with an
 * empty text: `reason` and `detail` are always present, so the caller has
 * something concrete to show the user.
 *
 * @module study-notes/ingest/scanned
 */

import { visibleCharCount } from './placeholder-marks.js'

/** Default average characters per page under which a file is considered a scan. */
export const DEFAULT_MIN_CHARS_PER_PAGE = 50

/**
 * Share of pages that must carry **no** text at all.
 *
 * The average alone is not enough: a two-slide deck or a picture book is
 * legitimately sparse, and calling it a scan would send the user to a paid OCR
 * run they do not need. A scan has both symptoms — a low average *and* almost
 * every page empty — so both are required.
 */
export const DEFAULT_EMPTY_PAGE_RATIO = 0.8

/**
 * @typedef {object} ScannedVerdict
 * @property {boolean} scanned
 * @property {number} avgCharsPerPage
 * @property {number} threshold
 * @property {string|null} reason Machine-readable why.
 * @property {string|null} detail Human sentence for the UI.
 */

/**
 * Decide whether a parse result looks like a scan.
 *
 * @param {{ text: string }[]} pages Pages (or slides / chapters) in order.
 * @param {{ threshold?: number, emptyRatio?: number }} [options]
 * @returns {ScannedVerdict}
 */
export function judgeScanned(pages, options = {}) {
  const threshold = Number.isFinite(options.threshold) && options.threshold > 0
    ? options.threshold
    : DEFAULT_MIN_CHARS_PER_PAGE
  if (!Array.isArray(pages) || pages.length === 0) {
    return {
      scanned: true,
      avgCharsPerPage: 0,
      threshold,
      reason: 'no-pages',
      detail: '没有解析出任何页，无法确认是扫描版还是文件损坏，请先确认文件完整。',
    }
  }
  let total = 0
  let empty = 0
  for (const page of pages) {
    const chars = visibleCharCount(page?.text ?? '')
    total += chars
    if (chars === 0) empty += 1
  }
  const emptyRatio = Number.isFinite(options.emptyRatio) && options.emptyRatio >= 0 && options.emptyRatio <= 1
    ? options.emptyRatio
    : DEFAULT_EMPTY_PAGE_RATIO
  const emptyPageRatio = Math.round((empty / pages.length) * 1000) / 1000
  const avgCharsPerPage = Math.round((total / pages.length) * 100) / 100
  if (avgCharsPerPage < threshold && emptyPageRatio >= emptyRatio) {
    return {
      scanned: true,
      avgCharsPerPage,
      threshold,
      reason: 'avg-chars-below-threshold',
      detail: `每页平均只有 ${avgCharsPerPage} 个字（阈值 ${threshold}），且 ${Math.round(emptyPageRatio * 100)}% 的页一个字都没有，这本大概率是扫描版：整页是图片，抽不出文字。要读文字得先 OCR，OCR 按页收费，需要你本人点头才会跑。`,
    }
  }
  return {
    scanned: false,
    avgCharsPerPage,
    threshold,
    reason: null,
    detail: null,
  }
}

/**
 * Page-level character table, which the acceptance criteria ask for and the
 * reader needs to show "this page has 3 characters, that one has 620".
 *
 * @param {{ text: string, chars?: number }[]} pages
 * @returns {{ index: number, chars: number }[]}
 */
export function charsPerPage(pages) {
  return pages.map((page, index) => ({
    index: index + 1,
    chars: typeof page?.chars === 'number' ? page.chars : visibleCharCount(page?.text ?? ''),
  }))
}
