/**
 * Ingest: one book at a time, parsed on demand, cached, original untouched.
 *
 * Flow for one file:
 *   1. hash the file (sha256, streamed) — this is also the proof we can hand
 *      back later that the original bytes never changed;
 *   2. look for `cache/<id>.json` with the same hash + cache version -> return
 *      it, no parsing at all (that is the "按需解析并缓存" behaviour);
 *   3. otherwise dispatch on the extension, write every recoverable figure to
 *      `assets/<id>/`, write the cache entry, and answer with the page table.
 *
 * The result always states whether text was actually recovered:
 * `scanned: true` + `textAvailable: false` cannot be mistaken for success, so a
 * scan never comes back as a pile of empty pages.
 *
 * @module study-notes/ingest
 */

import fs from 'node:fs'
import path from 'node:path'

import { ASSET_PREFIX } from '../assets.js'
import { extractEpub } from './epub.js'
import { extractMarkdown } from './markdown.js'
import { inferMetadata } from './metadata.js'
import { materialId, sha256, sha256OfFile } from './registry.js'
import { extractPdf } from './pdf/index.js'
import { extractPptx } from './pptx.js'
import { charsPerPage, judgeScanned } from './scanned.js'
import { visibleCharCount } from './placeholder-marks.js'

/** Extension -> format name. */
export const SUPPORTED_FORMATS = Object.freeze({
  '.pdf': 'pdf',
  '.pptx': 'pptx',
  '.epub': 'epub',
  // Markdown is an input format, not only an export one: the student's own notes
  // are `.md`, and they reflow through exactly the same page shape as EPUB.
  '.md': 'markdown',
  '.markdown': 'markdown',
})

/**
 * Bumped when the cache layout or the extractors change meaning.
 *
 * v5 (2026-11-08): control code points (C0 / DEL / C1) are dropped from the text
 * and replaced by `[?]` (t19). A v4 cache still carries them invisibly, so it
 * must be re-parsed rather than served.
 *
 * v4 (2026-11-08): text fidelity (t18) — math lookalikes are mapped back to
 * letters, PUA becomes `[?]`, decoration punctuation runs are dropped. A v3
 * cache still holds the old, wrong characters, so it must not be reused.
 *
 * v3 (2026-11-08): 4-component (CMYK/YCCK) JPEG figures are decoded and stored
 * as RGB PNG instead of being served as the raw JPEG bytes, which browsers
 * paint as a black rectangle. A v2 cache entry still points at those `.jpg`
 * files and would keep showing black, so it must not be reused.
 *
 * v2 (2026-11-08): figure labels became book-unique. A v1 cache entry carries
 * page-local labels (`fig-001` on many pages) and URLs that point at the files
 * which survived the overwrite, so it must never be served again — the check in
 * `readCache` would otherwise find those files present and hand back the wrong
 * figure.
 *
 * v6 (2026-11-08, t111): PPTX pages now carry `shapes` (box as a fraction of the
 * slide, font size per run, outline level) and `size` (slide cx/cy in EMU).
 * A v5 entry has neither, so a deck parsed before this would render as plain
 * paragraphs forever — bumping the version makes the next open re-parse it.
 */
export const CACHE_VERSION = 6

/** Refuse to parse a file bigger than this (a 1056-book tree is not the target). */
export const MAX_MATERIAL_BYTES = 512 * 1024 * 1024

/** Thrown for anything the caller should show verbatim. */
export class IngestError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message)
    this.name = 'IngestError'
    this.code = code
  }
}

/**
 * Which format a path holds, or null.
 *
 * @param {string} filePath
 * @returns {'pdf'|'pptx'|'epub'|'markdown'|null}
 */
export function detectFormat(filePath) {
  return SUPPORTED_FORMATS[path.extname(String(filePath)).toLowerCase()] ?? null
}

/**
 * Parse one material, or return its cache.
 *
 * @param {object} options
 * @param {string} options.filePath Path to the book (never copied, never moved).
 * @param {string} [options.materialId] Registry id when reading a registered book.
 * @param {{ assetsDir: string, cacheDir: string }} options.paths From `paths.layout()`.
 * @param {boolean} [options.force] Ignore the cache and re-parse.
 * @param {number} [options.minCharsPerPage] Scanned threshold override.
 * @returns {object} Parse result (see `README.md` §5 for the shape).
 */
export function ingestMaterial(options) {
  const { filePath, paths, force = false, minCharsPerPage } = options
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new IngestError('no file path given', 'no-path')
  }
  const resolved = path.resolve(filePath)
  let stat
  try {
    stat = fs.statSync(resolved)
  } catch {
    throw new IngestError(`file not found: ${resolved}`, 'not-found')
  }
  if (!stat.isFile()) throw new IngestError(`not a file: ${resolved}`, 'not-a-file')
  if (stat.size > MAX_MATERIAL_BYTES) {
    throw new IngestError(
      `file is ${stat.size} bytes, above the ${MAX_MATERIAL_BYTES} byte ingest cap`,
      'too-large',
    )
  }
  const format = detectFormat(resolved)
  if (format === null) {
    throw new IngestError(
      `unsupported format "${path.extname(resolved) || '(none)'}"; supported: ${Object.keys(SUPPORTED_FORMATS).join(', ')}`,
      'unsupported-format',
    )
  }

  const id = options.materialId ?? materialId(resolved)
  const hashBefore = sha256OfFile(resolved)

  if (!force) {
    const cached = readCache(paths.cacheDir, id, hashBefore)
    if (cached !== null && cached.path === resolved) {
      return { ...cached, fromCache: true, sha256After: sha256OfFile(resolved) }
    }
  }

  const buffer = fs.readFileSync(resolved)
  // The hash we took from disk and the bytes we are about to parse must agree;
  // if the file changed underneath us, parse the bytes we actually hashed.
  const parsedHash = sha256(buffer)
  if (parsedHash !== hashBefore) {
    throw new IngestError(
      'file changed while it was being read; re-run the ingest instead of trusting a mixed snapshot',
      'file-changed',
    )
  }

  let extracted
  try {
    extracted = format === 'pdf'
      ? extractPdf(buffer)
      : format === 'pptx'
        ? extractPptx(buffer)
        : format === 'markdown'
          // A `.md` resolves its figures against its own directory on disk,
          // unlike the archive formats which carry their parts with them.
          ? extractMarkdown(buffer, { baseDir: path.dirname(resolved) })
          : extractEpub(buffer)
  } catch (error) {
    throw new IngestError(`${format}: ${error.message}`, 'parse-failed')
  }

  const metadata = inferMetadata(resolved)
  const embeddedTitle = typeof extracted.title === 'string' && extracted.title.trim() !== ''
    ? extracted.title.trim()
    : null
  const title = pickTitle(format, embeddedTitle, metadata.title)
  // Front matter is metadata, but it never overrides what the file *is*: the
  // title still goes through pickTitle, and every value taken from it is marked
  // as such in `metadata.evidence` so a later reader can tell where it came from.
  const frontmatter = extracted.frontmatter ?? null
  if (frontmatter !== null) {
    for (const key of ['subject', 'grade', 'publisher']) {
      const value = frontmatter[key]
      if (typeof value === 'string' && value.trim() !== '') {
        metadata[key] = value.trim()
        metadata.evidence[key] = 'frontmatter'
      }
    }
  }
  const pages = materializeFigures(extracted.pages, paths.assetsDir, id)
  // Scanned-book judgement is about raster pages. A `.md` has none, so a short or
  // image-only note must not be reported as "扫描版，要 OCR 花钱" — say it has no
  // text instead, which the caller can show as-is.
  const verdict = format === 'markdown'
    ? {
      scanned: false,
      avgCharsPerPage: pages.length === 0
        ? 0
        : Math.round((pages.reduce((sum, page) => sum + visibleCharCount(page.text), 0) / pages.length) * 100) / 100,
      threshold: 0,
      reason: null,
      detail: null,
    }
    : judgeScanned(pages, { threshold: minCharsPerPage })
  const stats = summarize(pages)

  const result = {
    id,
    path: resolved,
    format,
    size: stat.size,
    sha256: hashBefore,
    fromCache: false,
    cacheVersion: CACHE_VERSION,
    parsedAt: new Date().toISOString(),
    title,
    embeddedTitle,
    metadata,
    unit: format === 'pptx' ? 'slide' : (format === 'epub' || format === 'markdown') ? 'chapter' : 'page',
    frontmatter,
    pageCount: pages.length,
    pages,
    pageCharCounts: charsPerPage(pages),
    stats,
    scanned: verdict.scanned,
    scannedReason: verdict.reason,
    scannedDetail: verdict.detail,
    scannedThreshold: verdict.threshold,
    avgCharsPerPage: verdict.avgCharsPerPage,
    textAvailable: !verdict.scanned,
    status: verdict.scanned ? 'scanned' : 'parsed',
    warnings: extracted.warnings ?? [],
  }

  writeCache(paths.cacheDir, id, result)
  const hashAfter = sha256OfFile(resolved)
  if (hashAfter !== hashBefore) {
    throw new IngestError(
      `the original file changed during parsing (${hashBefore} -> ${hashAfter}); text is not trustworthy`,
      'file-changed',
    )
  }
  return { ...result, sha256After: hashAfter }
}

/**
 * Which title to show.
 *
 * A PDF's `/Info /Title` is usually a print-shop code
 * (`35014-0-初中数学（五四学制）八年级下册_DJD`), while the file name in the
 * student's tree is the readable one — so for PDFs the path wins and the
 * embedded title is kept beside it. EPUB and PPTX metadata is written by humans
 * for readers, so there it wins.
 *
 * @param {string} format
 * @param {string|null} embeddedTitle
 * @param {string} pathTitle
 * @returns {string}
 */
export function pickTitle(format, embeddedTitle, pathTitle) {
  if (format === 'epub' || format === 'pptx' || format === 'markdown') return embeddedTitle ?? pathTitle
  return pathTitle !== '' ? pathTitle : (embeddedTitle ?? pathTitle)
}

/**
 * Write recoverable figures to `assets/<id>/` and swap their bytes for URLs.
 *
 * Asset file names are content-addressed by book id + figure label, which is
 * what lets the read-only route serve them `immutable`.
 *
 * **Figure numbers are book-unique, and this function is where that is
 * enforced.** The extractors number figures *within their own unit* — a PDF
 * page, a slide, an EPUB chapter — because that is all they can see. Writing
 * `${label}.${ext}` straight into one directory per book therefore let two
 * pages' `fig-001` overwrite each other: a measured textbook produced 74
 * figures across 49 pages and kept only **5** files, so the reader showed the
 * wrong diagram for most pages (the worst possible failure: it looks fine).
 *
 * One running counter across every page in reading order fixes all three
 * formats at once. The first figure of a book is still `fig-001`, so the URL
 * shape `/study-notes/assets/<id>/fig-001.jpg` and every consumer stay valid.
 * Labels are assigned to **every** figure, extracted or not, so a label always
 * names one specific figure in the book; only extracted ones get a file.
 *
 * @param {any[]} pages
 * @param {string} assetsDir
 * @param {string} id
 * @returns {any[]} Pages with `images[].url` set.
 */
export function materializeFigures(pages, assetsDir, id) {
  const bookDir = path.join(assetsDir, id)
  let prepared = false
  let figureNumber = 0
  return pages.map((page) => ({
    ...page,
    images: (page.images ?? []).map((image) => {
      figureNumber += 1
      const label = `fig-${String(figureNumber).padStart(3, '0')}`
      if (!image.ok || !image.data) {
        return {
          label,
          offset: image.offset,
          ok: false,
          ext: null,
          url: null,
          reason: image.reason ?? 'not-extracted',
        }
      }
      // 抽图自检：< 2KB 的图实测几乎全是纯黑/纯色占位（2026-11-09 真实数据：
      // fig-058.png 只有 1.0KB、抽样 3274 个像素全是 RGB(0,0,0)）。
      // 这种图不要写进 assets，也不要报成 ok——否则用户看到的是「显示坏了」，
      // 实际是「图没抽出来」。打上原因，让界面和报告能说清。
      // 抽图自检（只标记、不删除）：< 2KB 的图实测几乎全是纯黑/纯色占位
      // （2026-11-09 真实数据：fig-058.png 1.0KB、抽样 3274 像素全 RGB(0,0,0)）。
      // 保留文件 + 打上 suspicious 标记，让界面/报告说清「这张图没抽出来」，
      // 而不是静默当成正常图。
      const FIGURE_MIN_BYTES = 2048
      const suspicious = image.data.length < FIGURE_MIN_BYTES
      if (!prepared) {
        // A book's figure set is replaced wholesale, so a re-parse cannot leave
        // an older figure with a now-unused name behind.
        fs.rmSync(bookDir, { recursive: true, force: true })
        fs.mkdirSync(bookDir, { recursive: true })
        prepared = true
      }
      const fileName = `${label}.${image.ext}`
      fs.writeFileSync(path.join(bookDir, fileName), image.data)
      return {
        label,
        offset: image.offset,
        ok: true,
        ext: image.ext,
        url: `${ASSET_PREFIX}/${id}/${fileName}`,
        reason: suspicious ? `suspiciously-small:${image.data.length}B` : null,
        suspicious,
      }
    }),
  }))
}

/**
 * Totals the UI and the acceptance report both quote.
 *
 * @param {any[]} pages
 * @returns {{ pages: number, chars: number, avgCharsPerPage: number, figures: { found: number, extracted: number }, placeholders: { image: number, formula: number, unmapped: number } }}
 */
export function summarize(pages) {
  const placeholders = { image: 0, formula: 0, unmapped: 0 }
  let chars = 0
  let found = 0
  let extracted = 0
  for (const page of pages) {
    chars += page.chars ?? 0
    found += page.images?.length ?? 0
    extracted += (page.images ?? []).filter((image) => image.ok).length
    placeholders.image += page.placeholders?.image ?? 0
    placeholders.formula += page.placeholders?.formula ?? 0
    placeholders.unmapped += page.placeholders?.unmapped ?? 0
  }
  return {
    pages: pages.length,
    chars,
    avgCharsPerPage: pages.length === 0 ? 0 : Math.round((chars / pages.length) * 100) / 100,
    figures: { found, extracted },
    placeholders,
  }
}

/**
 * Cache path for one material.
 *
 * @param {string} cacheDir
 * @param {string} id
 * @returns {string}
 */
export function cachePath(cacheDir, id) {
  return path.join(cacheDir, `${id}.json`)
}

/**
 * Read a cache entry when it still describes the current bytes.
 *
 * @param {string} cacheDir
 * @param {string} id
 * @param {string} sha256 Current file hash.
 * @returns {object|null}
 */
export function readCache(cacheDir, id, sha256) {
  const file = cachePath(cacheDir, id)
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (parsed?.cacheVersion !== CACHE_VERSION) return null
  if (parsed?.sha256 !== sha256) return null
  // A figure file may have been deleted by hand; re-parse rather than serve a
  // page that points at a missing image.
  const bookDir = path.join(cacheDir, '..', 'assets', id)
  for (const page of parsed.pages ?? []) {
    for (const image of page.images ?? []) {
      if (image.ok !== true || typeof image.url !== 'string') continue
      const fileName = image.url.slice(image.url.lastIndexOf('/') + 1)
      if (!fs.existsSync(path.join(bookDir, fileName))) return null
    }
  }
  return parsed
}

/**
 * Persist a parse result.
 *
 * @param {string} cacheDir
 * @param {string} id
 * @param {object} result
 * @returns {void}
 */
export function writeCache(cacheDir, id, result) {
  fs.mkdirSync(cacheDir, { recursive: true })
  const file = cachePath(cacheDir, id)
  const temporary = `${file}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(result))
  fs.renameSync(temporary, file)
}
