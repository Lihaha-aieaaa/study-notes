/**
 * `study_pipeline_run`: one tool that does the whole loop — 摄取 → 切 note → 连图谱.
 *
 * Design doc §4.13, and the three things it says about this tool:
 *
 * 1. **It is a tool, not a background process.** The user says "把这本跑完",
 *    the model calls it, and the same call can be refused or stopped.
 * 2. **目标制，不是配额制.** The target is "that chapter is reviewable", so the
 *    cut is driven by the text (`targetChars`) with a safety cap
 *    (`maxNotes`), not by "stop after 20".
 * 3. **开工前报一句「大概 N 张、多少钱」，然后接着跑，不卡住等批准.**
 *    A tool call cannot interject mid-flight, so the estimate is (a) written to
 *    the Host log through `log()` before any note is written and (b) returned
 *    as the first line of the answer. There is no confirmation gate.
 *
 * What is *not* modelled yet (stated plainly so nobody reads it as done): the
 * note bodies are the book's own text — the split is deterministic. No model
 * rewrites a section into a note and no model writes quiz items, so the actual
 * spend of one run is **0 元**; the estimate also reports the token size a
 * later model pass would read, so the number is not a surprise then.
 *
 * @module study-notes/pipeline
 */
import { figureRef } from './assets.js'
import { auditFigures } from './figures.js'
import { ingestMaterial, IngestError } from './ingest/index.js'
import { getMaterial, markMaterialFailed, markMaterialParsed, registerMaterial } from './ingest/registry.js'
import { edgesFor, linkByTag, linkSequence } from './graph.js'
import { createNote, findNotes } from './notes.js'

/** Characters per note when nothing else is asked for. */
export const DEFAULT_TARGET_CHARS = 1200

/** Smallest useful note. */
export const MIN_TARGET_CHARS = 200

/** Largest note (a wall of text is not a note). */
export const MAX_TARGET_CHARS = 8000

/** Safety cap on one run; the *target* is the chapter, this is the airbag. */
export const DEFAULT_MAX_NOTES = 200

/** Chinese text ≈ 0.6 token per character (the ratio README §6.8 quotes). */
export const TOKENS_PER_CHAR = 0.6

/** One quiz item costs roughly this much output, used only for the estimate. */
const TOKENS_PER_NOTE_OUT = 160

/** Thrown for anything the model should relay verbatim. */
export class PipelineError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code) {
    super(message)
    this.name = 'PipelineError'
    this.code = code
  }
}

/**
 * Cut pages into note-sized segments.
 *
 * Pages are the only reliable unit the parsers give us (no paragraphs, no
 * headings — README §6.10 item 1), so a segment is "consecutive pages until
 * the character target is reached". Empty pages (a scan's blank page, a
 * cover) never start a note of their own.
 *
 * @param {{ index: number, text: string, chars?: number, images?: any[] }[]} pages
 * @param {{ targetChars?: number, maxNotes?: number }} [options]
 * @returns {{ page: number, pageEnd: number, text: string, chars: number, images: string[] }[]}
 */
export function splitPages(pages, options = {}) {
  const targetChars = clampTarget(options.targetChars)
  const maxNotes = clampMaxNotes(options.maxNotes)
  const segments = []
  let current = null

  for (const page of pages) {
    const text = typeof page.text === 'string' ? page.text.trim() : ''
    const chars = Number.isFinite(page.chars) ? page.chars : text.length
    const figures = (page.images ?? []).filter((image) => image.ok === true)
    if (text === '' && figures.length === 0) continue
    if (current === null || (current.chars >= targetChars && text !== '')) {
      if (current !== null) segments.push(current)
      current = { page: page.index, pageEnd: page.index, texts: [], chars: 0, images: [] }
    }
    if (text !== '') {
      current.texts.push(text)
      current.chars += chars
    }
    current.pageEnd = page.index
    for (const image of figures) {
      const ref = image.ref ?? `${image.label}.${image.ext}`
      current.images.push(ref)
    }
    if (segments.length >= maxNotes) break
  }
  if (current !== null) segments.push(current)

  return segments.slice(0, maxNotes).map((segment) => ({
    page: segment.page,
    pageEnd: segment.pageEnd,
    text: segment.texts.join('\n\n'),
    chars: segment.chars,
    images: segment.images,
  }))
}

/**
 * The one-line estimate quoted before the work starts.
 *
 * @param {{ notes: number, chars: number, targetChars?: number }} input
 * @returns {{ notes: number, chars: number, estTokensIn: number, estTokensOut: number, estTokens: number, estCny: number, line: string }}
 */
export function estimateRun(input) {
  const notes = Math.max(0, Math.trunc(input.notes))
  const chars = Math.max(0, Math.trunc(input.chars))
  const estTokensIn = Math.round(chars * TOKENS_PER_CHAR)
  const estTokensOut = notes * TOKENS_PER_NOTE_OUT
  const targetChars = clampTarget(input.targetChars)
  return {
    notes,
    chars,
    estTokensIn,
    estTokensOut,
    estTokens: estTokensIn + estTokensOut,
    estCny: 0,
    line: `预计 ${notes} 张 note（${chars} 字，每张约 ${targetChars} 字，约 ${estTokensIn + estTokensOut} token 量级）；本轮切分不调模型，实际花费 0 元。`,
  }
}

/**
 * Run ingest → cut → link for one material.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof import('./paths.js').layout>} paths
 * @param {{
 *   materialId?: string,
 *   path?: string,
 *   targetChars?: number,
 *   maxNotes?: number,
 *   linkGraph?: boolean,
 *   now?: string,
 *   log?: (line: string) => void,
 *   ingest?: typeof ingestMaterial,
 * }} options
 * @returns {object}
 */
export function runPipeline(db, paths, options = {}) {
  const now = options.now ?? new Date().toISOString()
  const log = options.log ?? (() => {})
  const row = resolveMaterial(db, { materialId: options.materialId, path: options.path })

  let parsed
  try {
    parsed = (options.ingest ?? ingestMaterial)({
      filePath: row.path,
      materialId: row.id,
      paths: { assetsDir: paths.assetsDir, cacheDir: paths.cacheDir },
    })
  } catch (error) {
    markMaterialFailed(db, row.id)
    if (error instanceof IngestError) throw new PipelineError(`${error.message}（${error.code}）`, error.code)
    throw error
  }
  markMaterialParsed(db, row.id, {
    sha256: parsed.sha256,
    status: parsed.status === 'scanned' ? 'scanned' : 'parsed',
    pageCount: parsed.pageCount,
    avgCharsPerPage: parsed.avgCharsPerPage,
  })

  if (parsed.textAvailable === false) {
    throw new PipelineError(
      `这本是扫描版（${parsed.pageCount} 页、每页平均 ${parsed.avgCharsPerPage} 字），没有文字可切 note；OCR 属于大批次花钱，按设计稿 §4.2.1 不自动跑。`,
      'scanned',
    )
  }

  const figures = auditFigures(parsed.pages)
  const segments = splitPages(parsed.pages, { targetChars: options.targetChars, maxNotes: options.maxNotes })
  if (segments.length === 0) throw new PipelineError('这本资料没有可切分的文字页', 'empty')

  const chars = segments.reduce((sum, segment) => sum + segment.chars, 0)
  const estimate = estimateRun({ notes: segments.length, chars, targetChars: options.targetChars })
  // Before any write: the estimate exists to be seen, so it goes to the Host
  // log immediately. No gate, no waiting — the run continues in this call.
  log(estimate.line)

  const existing = findNotes(db, { sourceMaterialId: row.id, limit: 200 })
  const existingByRange = new Map(existing.map((note) => [`${note.source.page}:${note.source.pageEnd}`, note]))
  const bookTitle = parsed.title ?? row.title ?? row.path

  const created = []
  const skipped = []
  for (const segment of segments) {
    const key = `${segment.page}:${segment.pageEnd}`
    const known = existingByRange.get(key)
    if (known !== undefined) {
      skipped.push(known.id)
      created.push(known)
      continue
    }
    const images = segment.images
      // A segment holds `<label>.<ext>`; the figure reference adds the book id
      // (`<materialId>/fig-001.jpg`), the same numbering the asset route and
      // the note layer use. No file is copied: this is the file the extractor
      // already wrote under `assets/<materialId>/`.
      .map((ref) => figureRef(`${row.id}/${ref}`))
      .filter((ref) => ref !== null)
    const note = createNote(db, {
      title: `${bookTitle} · ${segment.page === segment.pageEnd ? `P.${segment.page}` : `P.${segment.page}–${segment.pageEnd}`}`,
      body: segment.text,
      tags: pipelineTags(row),
      images,
      source: {
        path: row.path,
        materialId: row.id,
        page: segment.page,
        pageEnd: segment.pageEnd,
      },
      origin: 'pipeline',
      push: false,
      now,
    })
    created.push(note)
  }

  let graph = { edges: 0, sequence: 0, tags: [] }
  if (options.linkGraph !== false && created.length > 1) {
    const ids = created.map((note) => note.id)
    const sequence = linkSequence(db, ids, { now })
    const tags = linkByTag(
      db,
      created.map((note) => ({ id: note.id, tags: note.tags })),
      { now },
    )
    graph = {
      edges: sequence.created + tags.created,
      sequence: sequence.created,
      tags: tags.groups,
      total: edgesFor(db, ids).length,
    }
  }

  return {
    material: {
      id: row.id,
      title: bookTitle,
      path: row.path,
      format: parsed.format ?? row.format,
      pageCount: parsed.pageCount,
      unit: parsed.unit ?? 'page',
      fromCache: parsed.fromCache === true,
      status: parsed.status,
    },
    estimate,
    // Visibility, not a silent wrong picture: the asset layer can only serve
    // one file per label, and this says whether that is enough for this book.
    figures,
    notes: {
      created: created.length - skipped.length,
      skipped: skipped.length,
      ids: created.map((note) => note.id),
    },
    graph,
  }
}

/**
 * Resolve the material to run on.
 *
 * A path is registered first (path + hash only — never a copy), which is what
 * makes "把这本书跑完 <文件>" work on a book the registry has not seen.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ materialId?: string, path?: string }} input
 * @returns {object}
 */
export function resolveMaterial(db, input) {
  const id = typeof input.materialId === 'string' ? input.materialId.trim() : ''
  if (id !== '') {
    const row = getMaterial(db, id)
    if (row === undefined) throw new PipelineError(`没有登记过的资料编号：${id}`, 'unknown-material')
    return row
  }
  const filePath = typeof input.path === 'string' ? input.path.trim() : ''
  if (filePath === '') throw new PipelineError('请给 materialId 或 path（至少一个）', 'no-material')
  try {
    return registerMaterial(db, filePath)
  } catch (error) {
    throw new PipelineError(error instanceof Error ? error.message : String(error), 'register-failed')
  }
}

/**
 * Tags a pipeline note starts with. Knowledge tags are the *model's* job
 * later; these are the facts the path already tells us (README §6.4).
 *
 * @param {any} row Material row.
 * @returns {string[]}
 */
export function pipelineTags(row) {
  const tags = [row.subject, row.grade, row.volume].filter((value) => typeof value === 'string' && value !== '')
  return [...new Set(tags)]
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function clampTarget(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return DEFAULT_TARGET_CHARS
  return Math.min(Math.max(Math.trunc(number), MIN_TARGET_CHARS), MAX_TARGET_CHARS)
}

/**
 * @param {unknown} value
 * @returns {number}
 */
function clampMaxNotes(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_MAX_NOTES
  return Math.min(Math.trunc(number), DEFAULT_MAX_NOTES)
}
