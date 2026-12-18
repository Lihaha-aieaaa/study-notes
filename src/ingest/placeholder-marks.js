/**
 * The placeholder vocabulary, in one place.
 *
 * Design doc §4.2: a formula or figure the extractor cannot recover **must**
 * leave a marker at its original position. Silently dropping it makes a model
 * believe the source had no formula and invent one — the exact failure the old
 * project paid for.
 *
 * | marker  | meaning |
 * |---------|---------|
 * | `[图]`  | a figure sits here (extracted to a file, or undecodable) |
 * | `[公式]` | a typeset formula sits here and was not recovered |
 * | `[?]`   | glyphs exist but map to no Unicode character (broken encoding) |
 *
 * `[?]` is kept separate from `[公式]` on purpose: a CID font without
 * `/ToUnicode` is an encoding defect, and calling it mathematics would be a lie
 * the reader could not detect.
 *
 * @module study-notes/ingest/placeholder-marks
 */

export const IMAGE_MARKER = '[图]'
export const FORMULA_MARKER = '[公式]'
export const UNMAPPED_MARKER = '[?]'

/** Every marker, longest first (so a scan never matches `[` inside `[图]`). */
export const ALL_MARKERS = Object.freeze([FORMULA_MARKER, IMAGE_MARKER, UNMAPPED_MARKER])

/**
 * Count markers in a text.
 *
 * @param {string} text
 * @returns {{ image: number, formula: number, unmapped: number }}
 */
export function countMarkers(text) {
  const counts = { image: 0, formula: 0, unmapped: 0 }
  let rest = text
  for (const marker of ALL_MARKERS) {
    const key = marker === IMAGE_MARKER ? 'image' : marker === FORMULA_MARKER ? 'formula' : 'unmapped'
    const parts = rest.split(marker)
    counts[key] += parts.length - 1
    rest = parts.join('')
  }
  return counts
}

/**
 * Characters a reader actually sees, i.e. the text with every marker removed.
 *
 * @param {string} text
 * @returns {number}
 */
export function visibleCharCount(text) {
  let rest = text
  for (const marker of ALL_MARKERS) rest = rest.split(marker).join('')
  return [...rest.replace(/\s/g, '')].length
}
