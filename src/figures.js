/**
 * Figure audit: do the figures a book produced actually map one-to-one to
 * files on disk?
 *
 * ## Why this exists
 *
 * A real defect was measured here on 2026-11-08: `src/ingest/pdf/content.js`
 * labelled figures **per page** (`fig-001`, `fig-002`, … restarting on every
 * page) and `src/ingest/index.js` wrote `${label}.${ext}` into one directory per
 * book. Two pages that both carried a `fig-001` therefore overwrote each other —
 * 人教五•四学制数学八年级下册 produced **74** extracted figures across 49 pages
 * and kept only **5** files. The bytes were real and the asset route served them
 * with the right Content-Type; they were simply **not the figure that page
 * contained**, i.e. the reader showed the wrong diagram while looking healthy.
 *
 * ## What guarantees uniqueness now
 *
 * `materializeFigures()` (`src/ingest/index.js`) renumbers every figure with one
 * running counter across the whole book, in reading order, for all three
 * formats (PDF page / PPTX slide / EPUB chapter). The first figure of a book is
 * still `fig-001`, so the URL shape `/study-notes/assets/<id>/fig-001.jpg` is
 * unchanged for consumers. Extraction keeps page-local labels internally — a
 * page cannot know the book — and the comment there says so.
 *
 * ## What this audit is for
 *
 * It is the **regression guard**, not a known-defect display: `collision` must
 * be false for every real book, and `distinctLabels` must equal `extracted`.
 * If it reports true again, numbering has regressed to per-unit and two figures
 * share one file — that is a blocker, not a cosmetic warning.
 *
 * @module study-notes/figures
 */
import { FIGURE_REGRESSION_SENTENCE } from './figure-warning.js'

/**
 * Count what a parse produced versus what the assets directory can represent.
 *
 * @param {any[]} pages Pages from `ingestMaterial()`.
 * @returns {{
 *   found: number,
 *   extracted: number,
 *   distinctLabels: number,
 *   collision: boolean,
 *   detail: string|null,
 * }}
 */
export function auditFigures(pages) {
  let found = 0
  let extracted = 0
  const labels = new Set()
  for (const page of pages ?? []) {
    for (const image of page.images ?? []) {
      found += 1
      if (image.ok !== true) continue
      extracted += 1
      labels.add(String(image.label ?? ''))
    }
  }
  const distinctLabels = labels.size
  const collision = extracted > distinctLabels
  return {
    found,
    extracted,
    distinctLabels,
    collision,
    // One wording for the alarm (t32/t34). The sentence is built in
    // `src/figure-warning.js`; this audit calls it instead of restating the
    // failure mode in its own words, which is how t12 and t28 drifted apart. The
    // `摄取层` prefix identifies which layer reported it — it used to be the first
    // words of this message and is asserted by `test/pipeline.test.js`.
    detail: collision
      ? `摄取层${FIGURE_REGRESSION_SENTENCE(`${extracted} 张图只有 ${distinctLabels} 个不同文件`)}`
      : null,
  }
}
