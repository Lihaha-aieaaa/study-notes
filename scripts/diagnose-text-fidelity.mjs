/**
 * Read-only fidelity probe: our PDF text extraction vs poppler's `pdftotext`.
 *
 * Why this exists: "60561 字 / 均 480 字/页" only proves *volume*, not
 * correctness. A systematic character substitution would leave the counts
 * untouched and still poison every note and quiz built on that text. This
 * script answers "are the characters right?" with numbers instead of trust.
 *
 * Metrics per page (all machine-checkable):
 *   - `diffRate`   normalised Levenshtein distance between our text and
 *                  `pdftotext`'s text for the same page (whitespace ignored),
 *                  divided by the longer length. 0 = identical, 1 = disjoint.
 *   - `unexpected` characters we emit that the page's poppler text does not
 *                  contain at all (multiset difference), as a ratio.
 *   - `missingBoxes` count of U+25AE / U+25A1 / U+25AF / U+FFFD (missing glyph).
 *   - `pua`        count of Private Use Area characters (unmapped glyphs).
 *   - `asciiNoise` longest run of ASCII punctuation (the `!"#$%&'()*` artefact).
 *   - `diffRateSorted` the same Levenshtein distance on **sorted** characters:
 *     this isolates *character* fidelity from *reading order*, because the two
 *     extractors order some pages differently (poppler sorts by position and
 *     breaks on malformed marked content; we follow content-stream order).
 *
 * Usage:
 *   node scripts/diagnose-text-fidelity.mjs --pdf <book.pdf> \
 *        [--pages 11,12,15,20] [--out /tmp/diag] [--markdown]
 *
 * It never writes to the data directory and never modifies the PDF.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { extractPageContent } from '../src/ingest/pdf/content.js'
import { PdfDocument } from '../src/ingest/pdf/document.js'

/** Pages sampled by default when `--pages` is absent (includes 11 and 12). */
const DEFAULT_PAGES = [3, 5, 11, 12, 13, 18, 24, 33, 47, 60, 75, 88, 101, 118]

/**
 * Parse `--flag value` / `--flag=value` arguments.
 *
 * @param {string[]} argv
 * @returns {Record<string, string|boolean>}
 */
function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const [key, inline] = arg.slice(2).split('=')
    if (inline !== undefined) out[key] = inline
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[key] = argv[++i]
    else out[key] = true
  }
  return out
}

/**
 * Whitespace-free view used for comparison (line breaks are a layout choice,
 * not a character).
 *
 * @param {string} text
 * @returns {string}
 */
function visible(text) {
  return String(text).replace(/[\s\u00a0]+/g, '')
}

/**
 * Levenshtein distance (two-row DP; page strings are a few hundred chars).
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function levenshtein(a, b) {
  const left = [...a]
  const right = [...b]
  if (left.length === 0) return right.length
  if (right.length === 0) return left.length
  let previous = new Uint32Array(right.length + 1)
  let current = new Uint32Array(right.length + 1)
  for (let j = 0; j <= right.length; j += 1) previous[j] = j
  for (let i = 1; i <= left.length; i += 1) {
    current[0] = i
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
    }
    ;[previous, current] = [current, previous]
  }
  return previous[right.length]
}

/**
 * Character multiset of a string.
 *
 * @param {string} text
 * @returns {Map<string, number>}
 */
function multiset(text) {
  const map = new Map()
  for (const char of text) map.set(char, (map.get(char) ?? 0) + 1)
  return map
}

const MISSING_BOX = /[\u25AE\u25A1\u25AF\u25AD\uFFFD]/g
const PUA = /[\uE000-\uF8FF]/g
/**
 * The CJK "lookalike" band Founder math fonts map onto.
 *
 * Measured on 人教五•四学制数学八年级下册 P.12: the page's own `ToUnicode` CMap
 * says `<0042> → <7283> 犃`, `<0043> → <7285> 犅`, `<0044> → <7286> 犆` — i.e. the
 * math-italic A/B/C are declared as those CJK ideographs. On screen they read as
 * unrelated Chinese characters ("棺植/棺桶"), which is why a reader sees garbage
 * even though the extraction is byte-faithful.
 */
const LOOKALIKE = /[\u7280-\u72AF]/g

/**
 * Measure one page against poppler.
 *
 * @param {string} ours
 * @param {string} theirs
 * @returns {object}
 */
function compare(ours, theirs) {
  const a = visible(ours)
  const b = visible(theirs)
  const distance = levenshtein(a, b)
  const longer = Math.max(a.length, b.length, 1)
  const oursChars = multiset(a)
  const theirChars = multiset(b)
  let unexpected = 0
  for (const [char, count] of oursChars) {
    const available = theirChars.get(char) ?? 0
    if (count > available) unexpected += count - available
  }
  let missing = 0
  for (const [char, count] of theirChars) {
    const available = oursChars.get(char) ?? 0
    if (count > available) missing += count - available
  }
  const asciiRuns = a.match(/[!-/:-@[-`{-~]{4,}/g) ?? []
  const sortedOurs = [...a].sort().join('')
  const sortedTheirs = [...b].sort().join('')
  const sortedDistance = levenshtein(sortedOurs, sortedTheirs)
  return {
    oursVisible: a.length,
    popplerVisible: b.length,
    diffRate: Number((distance / longer).toFixed(4)),
    diffRateSorted: Number((sortedDistance / longer).toFixed(4)),
    distance,
    unexpected,
    unexpectedRate: Number((unexpected / Math.max(a.length, 1)).toFixed(4)),
    missing,
    missingBoxes: (a.match(MISSING_BOX) ?? []).length,
    pua: (a.match(PUA) ?? []).length,
    lookalike: (a.match(LOOKALIKE) ?? []).length,
    asciiNoiseChars: (a.match(/[!-/:-@[-`{-~]{2,}/g) ?? []).reduce((sum, run) => sum + run.length, 0),
    // "Garbage" in the sense that matters for a note or a quiz: characters that
    // do not render as the letter/symbol the book prints — PUA boxes, CJK
    // lookalikes from the math fonts, and the decoration-font punctuation run.
    garbageRate: Number(((((a.match(PUA) ?? []).length) + ((a.match(LOOKALIKE) ?? []).length)
      + ((a.match(/[!-/:-@[-`{-~]{2,}/g) ?? []).reduce((sum, run) => sum + run.length, 0))) / Math.max(a.length, 1)).toFixed(4)),
    asciiNoiseRuns: asciiRuns.length,
    longestAsciiNoise: asciiRuns.sort((x, y) => y.length - x.length)[0]?.slice(0, 20) ?? null,
  }
}

/**
 * A compact alignment for the character-level table: walk the DP traceback and
 * return runs of substitution/insertion/deletion with 12 chars of context.
 *
 * @param {string} ours
 * @param {string} theirs
 * @param {number} [limit]
 * @returns {{kind: 'sub'|'only-ours'|'only-theirs', ours: string, theirs: string, at: number}[]}
 */
function differences(ours, theirs, limit = 40) {
  const a = visible(ours)
  const b = visible(theirs)
  const n = a.length
  const m = b.length
  const width = m + 1
  const dp = new Uint32Array((n + 1) * width)
  for (let i = 0; i <= n; i += 1) dp[i * width] = i
  for (let j = 0; j <= m; j += 1) dp[j] = j
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i * width + j] = Math.min(dp[(i - 1) * width + j] + 1, dp[i * width + j - 1] + 1, dp[(i - 1) * width + j - 1] + cost)
    }
  }
  const out = []
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1] && dp[i * width + j] === dp[(i - 1) * width + j - 1]) {
      i -= 1
      j -= 1
      continue
    }
    const startI = i
    const startJ = j
    while (i > 0 && j > 0 && a[i - 1] !== b[j - 1] && dp[i * width + j] === dp[(i - 1) * width + j - 1] + 1) {
      i -= 1
      j -= 1
    }
    if (i === startI && j === startJ) {
      if (j > 0 && (i === 0 || dp[i * width + j] === dp[i * width + j - 1] + 1)) j -= 1
      else i -= 1
    }
    const oursSlice = a.slice(i, startI)
    const theirsSlice = b.slice(j, startJ)
    if (oursSlice !== '' || theirsSlice !== '') {
      out.push({
        kind: oursSlice !== '' && theirsSlice !== '' ? 'sub' : oursSlice !== '' ? 'only-ours' : 'only-theirs',
        ours: oursSlice,
        theirs: theirsSlice,
        at: i,
      })
    }
    if (out.length >= limit) break
  }
  return out.reverse()
}

/**
 * Run `pdftotext` for one page.
 *
 * @param {string} pdf
 * @param {number} page
 * @returns {string}
 */
function popplerPage(pdf, page) {
  return execFileSync('pdftotext', ['-f', String(page), '-l', String(page), '-enc', 'UTF-8', pdf, '-'], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
}

/**
 * Characters we emit that the page's poppler text lacks (and vice versa), as a
 * sorted list — the raw material for "is this a substitution or a reorder?".
 *
 * @param {string} ours
 * @param {string} theirs
 * @returns {{ char: string, code: string, ours: number, theirs: number }[]}
 */
function charDeltas(ours, theirs) {
  const a = multiset(visible(ours))
  const b = multiset(visible(theirs))
  const rows = []
  for (const char of new Set([...a.keys(), ...b.keys()])) {
    const left = a.get(char) ?? 0
    const right = b.get(char) ?? 0
    if (left === right) continue
    rows.push({ char, code: `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`, ours: left, theirs: right })
  }
  return rows.sort((x, y) => Math.abs(y.ours - y.theirs) - Math.abs(x.ours - x.theirs))
}

const args = parseArgs(process.argv.slice(2))
if (typeof args.pdf !== 'string') {
  console.error('usage: diagnose-text-fidelity.mjs --pdf <book.pdf> [--pages 11,12] [--out DIR]')
  process.exit(2)
}
const pdfPath = path.resolve(args.pdf)
const pages = typeof args.pages === 'string'
  ? args.pages.split(',').map((value) => Number(value.trim())).filter((value) => Number.isInteger(value) && value > 0)
  : DEFAULT_PAGES
const outDir = typeof args.out === 'string' ? path.resolve(args.out) : fs.mkdtempSync(path.join(os.tmpdir(), 'fidelity-'))
fs.mkdirSync(outDir, { recursive: true })

const started = new Date().toISOString()
const doc = PdfDocument.load(fs.readFileSync(pdfPath))
const pageCount = doc.pages.length

// `--sweep`: every page, our extractor only (no pdftotext) — answers "how
// widespread is this across the whole book?" without 126 subprocesses.
if (args.sweep === true) {
  const sweep = []
  for (let page = 1; page <= pageCount; page += 1) {
    const text = extractPageContent(doc, doc.pages[page - 1]).text
    const visibleText = visible(text)
    const pua = (visibleText.match(PUA) ?? []).length
    const lookalike = (visibleText.match(LOOKALIKE) ?? []).length
    const asciiNoiseChars = (visibleText.match(/[!-/:-@[-`{-\}]{2,}/g) ?? []).reduce((sum, run) => sum + run.length, 0)
    sweep.push({
      page,
      visible: visibleText.length,
      placeholders: (text.match(/\[\?\]/g) ?? []).length,
      pua,
      lookalike,
      asciiNoiseChars,
      garbageRate: Number(((pua + lookalike + asciiNoiseChars) / Math.max(visibleText.length, 1)).toFixed(4)),
    })
  }
  const withGarbage = sweep.filter((row) => row.garbageRate > 0)
  const aggregateSweep = {
    pages: sweep.length,
    pagesWithLookalikeOrPua: sweep.filter((row) => row.pua + row.lookalike > 0).length,
    pagesWithPlaceholders: sweep.filter((row) => row.placeholders > 0).length,
    totalVisible: sweep.reduce((sum, row) => sum + row.visible, 0),
    totalPua: sweep.reduce((sum, row) => sum + row.pua, 0),
    totalLookalike: sweep.reduce((sum, row) => sum + row.lookalike, 0),
    totalAsciiNoise: sweep.reduce((sum, row) => sum + row.asciiNoiseChars, 0),
    totalPlaceholders: sweep.reduce((sum, row) => sum + row.placeholders, 0),
    meanGarbageRate: Number((sweep.reduce((sum, row) => sum + row.garbageRate, 0) / sweep.length).toFixed(4)),
    worst: [...withGarbage].sort((a, b) => b.garbageRate - a.garbageRate).slice(0, 10),
  }
  fs.writeFileSync(path.join(outDir, 'sweep.json'), JSON.stringify({ generatedAt: started, pdf: pdfPath, aggregate: aggregateSweep, pages: sweep }, null, 2))
  console.log(JSON.stringify(aggregateSweep, null, 1))
  console.log(`sweep report: ${path.join(outDir, 'sweep.json')}`)
  process.exit(0)
}

const rows = []
const perPageTexts = []
for (const page of pages) {
  if (page > pageCount) continue
  const ours = extractPageContent(doc, doc.pages[page - 1]).text
  let theirs = ''
  try {
    theirs = popplerPage(pdfPath, page)
  } catch (error) {
    theirs = ''
    rows.push({ page, error: String(error.message).slice(0, 80) })
  }
  const metrics = compare(ours, theirs)
  rows.push({ page, ...metrics })
  perPageTexts.push({ page, ours, theirs })
}

const valid = rows.filter((row) => row.error === undefined)
const aggregate = valid.length === 0 ? null : {
  pages: valid.length,
  meanDiffRate: Number((valid.reduce((sum, row) => sum + row.diffRate, 0) / valid.length).toFixed(4)),
  worst: [...valid].sort((x, y) => y.diffRate - x.diffRate).slice(0, 5).map((row) => ({ page: row.page, diffRate: row.diffRate })),
  totalMissingBoxes: valid.reduce((sum, row) => sum + row.missingBoxes, 0),
  totalPua: valid.reduce((sum, row) => sum + row.pua, 0),
  totalUnexpected: valid.reduce((sum, row) => sum + row.unexpected, 0),
  totalLookalike: valid.reduce((sum, row) => sum + row.lookalike, 0),
  totalGarbageChars: valid.reduce((sum, row) => sum + row.pua + row.lookalike + row.asciiNoiseChars, 0),
  meanGarbageRate: Number((valid.reduce((sum, row) => sum + row.garbageRate, 0) / valid.length).toFixed(4)),
  totalOursVisible: valid.reduce((sum, row) => sum + row.oursVisible, 0),
}

// Token scan: the strings a human reported seeing on screen. Reported for both
// extractors so a "we replaced X" claim can be checked against "poppler too".
const TOKENS = typeof args.tokens === 'string'
  ? args.tokens.split(',').map((value) => value.trim()).filter(Boolean)
  : ['棺桐', '棺桶', '梢桶', '桶植', '▮', '犃', '犅', '犆', '\uE000']
const tokenScan = TOKENS.map((token) => ({
  token,
  ours: perPageTexts.reduce((sum, entry) => sum + entry.ours.split(token).length - 1, 0),
  poppler: perPageTexts.reduce((sum, entry) => sum + entry.theirs.split(token).length - 1, 0),
}))

const charDeltasAll = perPageTexts.map((entry) => ({ page: entry.page, deltas: charDeltas(entry.ours, entry.theirs).slice(0, 12) }))

const p12 = perPageTexts.find((entry) => entry.page === 12)
const report = {
  generatedAt: started,
  command: `node scripts/diagnose-text-fidelity.mjs --pdf ${JSON.stringify(pdfPath)} --pages ${pages.join(',')}`,
  pdf: { path: pdfPath, pages: pageCount, bytes: fs.statSync(pdfPath).size },
  popplerVersion: execFileSync('pdftotext', ['-v'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\n')[0],
  aggregate,
  tokens: tokenScan,
  charDeltas: charDeltasAll,
  rows: valid,
  differencesPage12: p12 === undefined ? null : differences(p12.ours, p12.theirs).slice(0, 40),
  textsPage12: p12 === undefined ? null : { ours: p12.ours, poppler: p12.theirs },
}

for (const entry of perPageTexts) {
  fs.writeFileSync(path.join(outDir, `page-${String(entry.page).padStart(3, '0')}-ours.txt`), entry.ours)
  fs.writeFileSync(path.join(outDir, `page-${String(entry.page).padStart(3, '0')}-poppler.txt`), entry.theirs)
}
fs.writeFileSync(path.join(outDir, 'fidelity.json'), JSON.stringify(report, null, 2))

// Human-readable summary (always printed; it is the point of the tool).
const header = ['page', 'ours', 'poppler', 'diffRate', 'diffSorted', 'garbageRate', 'pua', 'lookalike', 'asciiChars']
console.log(header.join('\t'))
for (const row of valid) {
  console.log([row.page, row.oursVisible, row.popplerVisible, row.diffRate, row.diffRateSorted, row.garbageRate, row.pua, row.lookalike, row.asciiNoiseChars].join('\t'))
}
console.log('---')
console.log(JSON.stringify(aggregate, null, 1))
console.log('tokens:', JSON.stringify(tokenScan))
console.log(`report: ${path.join(outDir, 'fidelity.json')}`)
