/**
 * The material endpoint: one registered book, parsed on demand, as JSON.
 *
 * This is the bridge between the ingest layer (t2) and everything that wants
 * to *show* a book: the reader page, and the `study_source_open` tool (which
 * only needs the material row, but must agree with this payload on ids and
 * URLs).
 *
 * Rules inherited from the ingest layer and not re-implemented here:
 * - the file is opened read-only and **never copied** (`registerMaterial`
 *   stores a path + hash only);
 * - parsing is cached in `cache/<id>.json` and figures in
 *   `assets/<id>/fig-00N.(png|jpg)` — this module only reads those back;
 * - the `materials.status` column is advanced **here**, because `ingestMaterial`
 *   deliberately has no database handle (README §6.10 item 9). That sentence
 *   was corrected by the captain on 2026-11-08: ingest DOES write `cache/` and
 *   `assets/`; what it does not do is update the `materials` row.
 *
 * @module study-notes/material-api
 */
import { IngestError, ingestMaterial } from './ingest/index.js'
import { findSearchMatches } from '../web/text-search.js'
import { ALL_MARKERS } from './ingest/placeholder-marks.js'
import { getMaterial, markMaterialFailed, markMaterialParsed, registerMaterial } from './ingest/registry.js'
import { figureUrl } from './assets.js'
import { ensureMaterialOrder, materialOrderView } from './order.js'
import { auditFigures } from './figures.js'
import { figureCaption, figureGloss } from './gloss.js'

/** Refuse to serialise a book bigger than this into one JSON response. */
export const MAX_PAYLOAD_CHARS = 4 * 1024 * 1024

/**
 * 一页最多带多少个形状（t137）。
 *
 * 数字来自本单验收（用户 2026-11-08 定的口径是「单页 shapes 超过 200 个就截断并
 * 说一句」）。真实课件单页最多 8 个形状，200 是「再多也画不清」的硬顶，不是常态。
 */
export const MAX_PAGE_SHAPES = 200

/**
 * Read (and if needed parse) one material, addressed by its registry id.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof import('./paths.js').layout>} paths
 * @param {string} id Material id (`registerMaterial` returns it).
 * @param {{ force?: boolean, ingest?: typeof ingestMaterial, page?: number|null, search?: string }} [options]
 * @returns {object} `{ ok: true, material, pages, ... }` or `{ ok: false, code, error }`.
 */
export function materialPayload(db, paths, id, options = {}) {
  // Reading a material is when it gets its position ("读这份材料时就给"): the
  // file name is already in the row, so this is one regex and no extra I/O. A
  // user-set position is never overwritten.
  const materialId = getMaterial(db, id)?.id
  const row = materialId === undefined ? undefined : ensureMaterialOrder(db, materialId)
  if (row === undefined) {
    return { ok: false, code: 'unknown-material', error: `没有登记过的资料编号：${id}` }
  }
  let parsed
  try {
    parsed = (options.ingest ?? ingestMaterial)({
      filePath: row.path,
      materialId: row.id,
      paths: { assetsDir: paths.assetsDir, cacheDir: paths.cacheDir },
      force: options.force === true,
    })
  } catch (error) {
    // A file that moved is a registration problem, not a parse problem; say so
    // instead of reporting "parse failed" for a PDF that is simply gone.
    if (error instanceof IngestError && error.code === 'not-found') {
      markMaterialFailed(db, row.id)
      return { ok: false, code: 'not-found', error: `资料文件不在了：${row.path}` }
    }
    markMaterialFailed(db, row.id)
    return { ok: false, code: 'parse-failed', error: error instanceof Error ? error.message : String(error) }
  }

  markMaterialParsed(db, row.id, {
    sha256: parsed.sha256,
    status: parsed.status === 'scanned' ? 'scanned' : 'parsed',
    pageCount: parsed.pageCount,
    avgCharsPerPage: parsed.avgCharsPerPage,
  })

  // Search the complete cached text, before the reading response is truncated.
  if (typeof options.search === 'string') {
    const textAvailable = parsed.pages.some(page => searchableText(page.text) !== '')
    return {
      ok: true, materialId: row.id, query: options.search.trim(),
      pageCount: parsed.pageCount, unit: parsed.unit ?? 'page',
      textAvailable,
      hits: textAvailable ? searchMaterialPages(parsed.pages, options.search) : [],
    }
  }

  const pages = selectPages(parsed.pages, options.page)
  // Resolved once: the figure captions below need it, and `material` is
  // declared after the projection loop.
  const bookTitle = parsed.title ?? row.title ?? null
  const total = pages.reduce((sum, page) => sum + (page.text?.length ?? 0), 0)
  const truncated = total > MAX_PAYLOAD_CHARS
  let budget = MAX_PAYLOAD_CHARS
  const projected = []
  // 摄取层的 warnings 可能不存在；后面形状截断还要往里追加，所以先摊成数组。
  const warnings = [...(parsed.warnings ?? [])]
  for (const page of pages) {
    const text = truncated ? page.text.slice(0, Math.max(0, budget)) : page.text
    budget -= text.length
    const projectedPage = {
      index: page.index,
      text: truncated && text.length < page.text.length ? `${text}…` : text,
      chars: page.chars,
      placeholders: page.placeholders ?? { image: 0, formula: 0, unmapped: 0 },
      images: (page.images ?? []).map((image, ordinal) => {
        // The gloss is quoted from this page's text and labelled as such
        // (src/gloss.js); a scanned page says it has no text instead of
        // inventing a reading.
        const gloss = figureGloss(page.text, { ordinal })
        return {
          label: image.label,
          ok: image.ok === true,
          ext: image.ext ?? null,
          // Same reference scheme as the note layer: <materialId>/fig-001.jpg.
          url: image.ok === true ? figureUrl(image.url ?? `${row.id}/${image.label}.${image.ext}`) : null,
          caption: figureCaption({ title: bookTitle, page: page.index }),
          gloss: gloss.gloss,
          glossSource: gloss.glossSource,
          reason: image.reason ?? null,
        }
      }),
    }
    // t137：PPTX 页要把版式一起带出去。PDF 页没有 shapes/size，就不加这两个键
    // （前端靠「有没有 shapes」决定是原样排版还是降级成文字流）。
    if (Array.isArray(page.shapes)) {
      projectedPage.shapes = projectShapes(page, warnings)
      const size = page.size
      if (size !== undefined && size !== null) {
        projectedPage.size = { cx: size.cx, cy: size.cy, aspect: size.aspect }
      }
    }
    projected.push(projectedPage)
    if (truncated && budget <= 0) break
  }

  const material = {
    id: row.id,
    path: row.path,
    title: bookTitle,
    format: parsed.format ?? row.format,
    unit: parsed.unit ?? 'page',
    pageCount: parsed.pageCount,
    scanned: parsed.scanned === true,
    textAvailable: parsed.textAvailable !== false,
    status: parsed.status,
    metadata: {
      subject: row.subject,
      volume: row.volume,
      semester: row.semester,
      grade: row.grade,
      stage: row.stage,
      publisher: row.publisher,
      edition: row.edition,
    },
    stats: parsed.stats,
    sha256: parsed.sha256,
    fromCache: parsed.fromCache === true,
    // Position between materials; `missing` = 未定位 (sorts last, never first).
    order: materialOrderView(row),
  }

  return {
    ok: true,
    material,
    figures: auditFigures(parsed.pages),
    pages: projected,
    pageCount: parsed.pageCount,
    unit: material.unit,
    truncated,
    warnings,
  }
}

/**
 * 一个形状只留**渲染真正用到**的字段（t137）。
 *
 * 渲染端（`client.js` 的 `PptxShape`）只读：`kind` / `role` / `box` /
 * `paragraphs[].level` / `paragraphs[].runs[].{text,sizePt,bold}` / `image`。
 * 摄取层给的其它东西（段落的拼接文本、`sizeDefaulted`、`rId`…）一律不带出去——
 * 不许把整页 XML 或无关字段塞进 HTTP 响应。
 *
 * @param {object} shape
 * @returns {object}
 */
function projectShape(shape) {
  const box = shape.box ?? null
  const projected = {
    kind: shape.kind ?? null,
    role: shape.role ?? null,
    box: box === null
      ? null
      : { x: box.x ?? 0, y: box.y ?? 0, w: box.w ?? 0, h: box.h ?? 0, approx: box.approx === true },
  }
  const paragraphs = Array.isArray(shape.paragraphs) ? shape.paragraphs : []
  projected.paragraphs = paragraphs.map((paragraph) => ({
    level: Number(paragraph?.level ?? 0),
    runs: (Array.isArray(paragraph?.runs) ? paragraph.runs : []).map((run) => ({
      text: String(run?.text ?? ''),
      sizePt: run?.sizePt ?? null,
      bold: run?.bold === true,
    })),
  }))
  // 图片只要一个能拼进 URL 的字符串（`<id>/image/<这里>`），不要 blob 元数据。
  const image = shape.image
  if (image !== undefined && image !== null) {
    projected.image = typeof image === 'string' ? image : (image.blobPath ?? null)
  }
  return projected
}

/**
 * 一页的形状数组 + 页尺寸；截断时往 `warnings` 里说一句（t137）。
 *
 * @param {{ index: number, shapes?: object[] }} page
 * @param {string[]} warnings 会被原地追加
 * @returns {object[]}
 */
function projectShapes(page, warnings) {
  const shapes = Array.isArray(page.shapes) ? page.shapes : []
  if (shapes.length > MAX_PAGE_SHAPES) {
    warnings.push(`第 ${page.index} 页有 ${shapes.length} 个形状，只返回前 ${MAX_PAGE_SHAPES} 个`)
    return shapes.slice(0, MAX_PAGE_SHAPES).map(projectShape)
  }
  return shapes.map(projectShape)
}

/**
 * One page, or every page.
 *
 * @param {any[]} pages
 * @param {number|null|undefined} page 1-based page number.
 * @returns {any[]}
 */
function selectPages(pages, page) {
  const number = Number(page)
  if (!Number.isFinite(number) || number <= 0) return pages
  const index = Math.trunc(number) - 1
  const found = pages[index]
  return found === undefined ? [] : [found]
}

/**
 * Register a path (no parse) and return its row. Used when a tool opens a
 * source the registry has not seen yet.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} filePath
 * @returns {object|undefined}
 */
export function registerSource(db, filePath) {
  return registerMaterial(db, filePath)
}


function searchableText(value) {
  let text = String(value ?? '')
  for (const marker of ALL_MARKERS) text = text.split(marker).join(' ')
  return text.trim()
}

/** All occurrences within one material, in page and text order. */
export function searchMaterialPages(pages, query) {
  // One reading line either side, using reader.html's default character measure.
  const context = 66
  const hits = []
  for (const page of pages) {
    const { text, matches } = findSearchMatches(searchableText(page.text), query)
    for (const [occurrence, { start, end, match }] of matches.entries()) {
      hits.push({
        page: page.index, occurrence,
        before: (start > context ? '…' : '') + text.slice(Math.max(0, start - context), start),
        match,
        after: text.slice(end, end + context) + (end + context < text.length ? '…' : ''),
      })
    }
  }
  return hits.sort((a, b) => a.page - b.page || a.occurrence - b.occurrence)
}
