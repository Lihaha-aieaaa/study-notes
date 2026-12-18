/**
 * PPTX (Office Open XML presentation) text + figure extraction.
 *
 * A `.pptx` is a zip. Reading order is not the file name order — it is the
 * `<p:sldIdLst>` order in `ppt/presentation.xml`, resolved through
 * `ppt/_rels/presentation.xml.rels`. That matters: reordering slides in
 * PowerPoint renames nothing, so `slide3.xml` may well be the first slide.
 *
 * Text lives in `<a:t>` runs, paragraphs end at `</a:p>`, formulas are OMML
 * (`<m:oMath>`, `[公式]`), pictures are `<a:blip r:embed="rIdN">` (`[图]`).
 *
 * ## Why geometry is extracted (t111)
 *
 * A slide is a **canvas**, not a stream: the presenter put the title top-left,
 * a picture on the right, a bullet list below. Flattening that into paragraphs
 * loses the one thing that made the deck readable. So every shape also carries
 * its box (`a:off`/`a:ext`) as a **fraction of the slide** — never pixels — and
 * every run carries its font size. The renderer can then put things back where
 * the author put them, using the file's own layout instead of an external
 * converter that the user may not have installed (t111: 不抄近路).
 *
 * @module study-notes/ingest/pptx
 */

import path from 'node:path'

import { extractFlow } from './markup.js'
import { ZipArchive } from './zip.js'

/** Media extensions we can serve as figures. */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])

/**
 * @typedef {object} ExtractedPage
 * @property {number} index 1-based.
 * @property {string} name Slide / chapter label.
 * @property {string} text
 * @property {number} chars
 * @property {{ image: number, formula: number, unmapped: number }} placeholders
 * @property {{ label: string, offset: number, ok: boolean, ext: string|null, data: Buffer|null, reason: string|null }[]} images
 * @property {{ cx: number, cy: number, aspect: number }} size Slide size in EMU from `p:sldSz`.
 * @property {SlideShape[]} shapes Laid-out shapes, in document order (t111).
 */

/**
 * @typedef {object} SlideBox
 * @property {number} x Fraction of the slide width (0–1).
 * @property {number} y Fraction of the slide height (0–1).
 * @property {number} w Fraction of the slide width (0–1).
 * @property {number} h Fraction of the slide height (0–1).
 * @property {boolean} approx True when the shape had no `a:xfrm` and we had to fall back.
 */

/**
 * @typedef {object} SlideRun
 * @property {string} text
 * @property {number} sizePt Font size in points (`a:rPr@sz` / 100).
 * @property {boolean} bold
 * @property {boolean} sizeDefaulted True when `a:rPr@sz` was absent and we used the fallback.
 */

/**
 * @typedef {object} SlideParagraph
 * @property {number} level 1-based outline level (`a:pPr@lvl` + 1); 1 = top level.
 * @property {SlideRun[]} runs
 * @property {string} text
 */

/**
 * @typedef {object} SlideShape
 * @property {'text'|'picture'} kind
 * @property {'title'|'subTitle'|'body'|null} role Placeholder role, when the shape is one.
 * @property {SlideBox} box
 * @property {SlideParagraph[]} paragraphs Empty for pictures.
 * @property {{ blobPath: string, rId: string }|{ missing: true, reason: string }} [image] Pictures only.
 */

/**
 * Extract every slide, in presentation order.
 *
 * @param {Buffer} buffer
 * @returns {{ pages: ExtractedPage[], title: string|null, warnings: string[] }}
 */
export function extractPptx(buffer) {
  const zip = ZipArchive.open(buffer)
  const warnings = []
  const presentation = zip.readText('ppt/presentation.xml')
  if (presentation === null) {
    throw new Error('pptx: ppt/presentation.xml is missing (not a presentation?)')
  }
  const rels = parseRelationships(zip.readText('ppt/_rels/presentation.xml.rels') ?? '', 'ppt')
  const slidePaths = slideOrder(presentation, rels, zip)
  if (slidePaths.length === 0) warnings.push('pptx: no slides listed in the presentation')

  const coreTitle = readCoreTitle(zip)
  const size = readSlideSize(presentation) ?? DEFAULT_SLIDE_SIZE
  const pages = []
  for (const [index, slidePath] of slidePaths.entries()) {
    const markup = zip.readText(slidePath)
    if (markup === null) {
      warnings.push(`pptx: ${slidePath} is listed but missing from the archive`)
      continue
    }
    const flow = extractFlow(markup, {
      textTags: ['t'],
      blockTags: ['p'],
      breakTags: ['br'],
      skipTags: ['script', 'style'],
      formulaTags: ['omath'],
      imageTags: ['blip', 'img', 'svg'],
      collapseSpace: false,
    })
    const slideRels = parseRelationships(
      zip.readText(slideRelationshipsPath(slidePath)) ?? '',
      path.posix.dirname(slidePath),
    )
    const images = resolveImages(zip, flow.images, slideRels, path.posix.dirname(slidePath), warnings)
    // Layout is read straight from the slide XML (t111). It never replaces
    // `text` — search and note-making still read the plain-text flow above.
    const shapes = extractShapes(markup, {
      size,
      rels: slideRels,
      baseDir: path.posix.dirname(slidePath),
      slideIndex: index + 1,
      warnings,
    })
    pages.push({
      index: index + 1,
      name: slideName(index, markup),
      text: flow.text,
      chars: flow.chars,
      placeholders: flow.placeholders,
      images,
      size: { cx: size.cx, cy: size.cy, aspect: size.cy === 0 ? 0 : size.cx / size.cy },
      shapes,
    })
  }
  return {
    pages,
    title: coreTitle ?? firstLine(pages[0]?.text ?? ''),
    slideSize: { cx: size.cx, cy: size.cy },
    warnings,
  }
}


/**
 * Slide size from `<p:sldSz cx cy>` (EMU). 1 inch = 914400 EMU.
 *
 * @param {string} presentation presentation.xml text.
 * @returns {{ cx: number, cy: number }|null}
 */
export function readSlideSize(presentation) {
  const match = /<p:sldSz\b([^>]*)>/.exec(presentation)
  if (match === null) return null
  const cx = Number(/\bcx\s*=\s*"(\d+)"/.exec(match[1])?.[1])
  const cy = Number(/\bcy\s*=\s*"(\d+)"/.exec(match[1])?.[1])
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return null
  return { cx, cy }
}

/**
 * Fallback size when `p:sldSz` is absent: 16:9 widescreen (12192000 × 6858000
 * EMU), which is what PowerPoint writes by default. It is a *fallback*, and the
 * caller gets it only when the file does not say — never in place of a real size.
 */
export const DEFAULT_SLIDE_SIZE = Object.freeze({ cx: 12192000, cy: 6858000 })

/** Body-text fallback when a run has no `a:rPr@sz` (18pt, PowerPoint's default). */
export const DEFAULT_FONT_PT = 18

/**
 * Read every shape's box, role, paragraphs, runs and picture on one slide.
 *
 * Everything positional is a fraction of the slide (`box.x` = left / slide
 * width), so a renderer works at any pixel size and nothing is hard-coded.
 *
 * @param {string} markup slide XML.
 * @param {{
 *   size: { cx: number, cy: number },
 *   rels: Map<string, string>,
 *   baseDir: string,
 *   slideIndex: number,
 *   warnings: string[],
 * }} input
 * @returns {SlideShape[]}
 */
export function extractShapes(markup, input) {
  const { size, rels, baseDir, slideIndex, warnings } = input
  const shapes = []
  const warnedSlides = new Set()
  // `<p:sp>` and `<p:pic>` do not nest inside each other, so a scan for the
  // opening tag plus a slice to its own closing tag is enough — and it keeps
  // document order, which is what a renderer needs for z-order.
  for (const match of markup.matchAll(/<(p:sp|p:pic)\b[^>]*>/g)) {
    const kind = match[1] === 'p:pic' ? 'picture' : 'text'
    const tagName = match[1]
    const start = match.index
    const block = sliceElement(markup, start, tagName)
    if (block === null) continue
    // A placeholder may legitimately inherit its box from the layout, so a
    // missing `a:xfrm` there is normal and stays quiet; a plain text box or a
    // picture without one is worth one warning per slide.
    const roleForBox = kind === 'picture' ? null : readPlaceholderRole(block)
    const box = readBox(block, size, {
      slideIndex,
      warnings,
      warn: roleForBox === null && !warnedSlides.has(slideIndex),
    })
    if (box.approx) warnedSlides.add(slideIndex)
    if (kind === 'picture') {
      const rId = /<a:blip\b[^>]*r:embed\s*=\s*"([^"]+)"/.exec(block)?.[1] ?? ''
      const target = rId === '' ? undefined : rels.get(rId)
      const image = target === undefined
        ? { missing: /** @type {const} */ (true), reason: rId === '' ? 'no-blip-reference' : `unresolved-${rId}` }
        : { blobPath: target, rId }
      if (image.missing === true) {
        warnings.push(`pptx: slide ${slideIndex} has a picture whose image could not be resolved (${image.reason})`)
      }
      shapes.push({ kind, role: null, box, paragraphs: [], image })
      continue
    }
    shapes.push({ kind, role: roleForBox, box, paragraphs: readParagraphs(block) })
  }
  return shapes
}

/**
 * Slice one element out of the XML, by matching nested same-name open/close tags.
 *
 * @param {string} markup
 * @param {number} start Index of the opening tag.
 * @param {string} tagName e.g. `p:sp`.
 * @returns {string|null}
 */
function sliceElement(markup, start, tagName) {
  const open = new RegExp(`<${tagName}\\b`, 'g')
  const close = new RegExp(`</${tagName}>`, 'g')
  open.lastIndex = start
  const first = open.exec(markup)
  if (first === null) return null
  let depth = 0
  let cursor = start
  while (cursor < markup.length) {
    open.lastIndex = cursor
    close.lastIndex = cursor
    const nextOpen = open.exec(markup)
    const nextClose = close.exec(markup)
    if (nextClose === null) return null
    if (nextOpen !== null && nextOpen.index < nextClose.index) {
      depth += 1
      cursor = nextOpen.index + nextOpen[0].length
      continue
    }
    depth -= 1
    cursor = nextClose.index + nextClose[0].length
    if (depth === 0) return markup.slice(start, cursor)
  }
  return null
}

/**
 * `a:xfrm` box → fractions of the slide. A shape without one is placed at 0,0
 * with full width and zero height, and says so (`approx`), rather than throwing.
 *
 * @param {string} block
 * @param {{ cx: number, cy: number }} size
 * @param {{ slideIndex: number, warnings: string[], warn?: boolean }} context
 * @returns {SlideBox}
 */
export function readBox(block, size, context) {
  const xfrm = /<a:xfrm\b[\s\S]*?<\/a:xfrm>/.exec(block)?.[0] ?? null
  const off = xfrm === null ? null : /<a:off\b([^>]*)\/?>/.exec(xfrm)
  const ext = xfrm === null ? null : /<a:ext\b([^>]*)\/?>/.exec(xfrm)
  const num = (attrs, name) => {
    const raw = attrs === null ? undefined : new RegExp(`\\b${name}\\s*=\\s*"(-?\\d+)"`).exec(attrs[1])?.[1]
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  }
  const x = num(off, 'x')
  const y = num(off, 'y')
  const cx = num(ext, 'cx')
  const cy = num(ext, 'cy')
  if (x === null || y === null || cx === null || cy === null) {
    if (context.warn !== false) {
      context.warnings.push(
        `pptx: slide ${context.slideIndex} has a shape without a usable a:xfrm; placed at 0,0 with full width`,
      )
    }
    return { x: 0, y: 0, w: 1, h: 0, approx: true }
  }
  return {
    x: clamp01(x / size.cx),
    y: clamp01(y / size.cy),
    w: clamp01(cx / size.cx),
    h: clamp01(cy / size.cy),
    approx: false,
  }
}

/** @param {number} value @returns {number} */
function clamp01(value) {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

/**
 * Placeholder role: `p:ph type="title"` / `ctrTitle` → `title`, `subTitle` →
 * `subTitle`, everything else (including no placeholder) → `body`/null.
 *
 * @param {string} block
 * @returns {'title'|'subTitle'|'body'|null}
 */
export function readPlaceholderRole(block) {
  const ph = /<p:ph\b([^>]*)\/?>/.exec(block)
  if (ph === null) return null
  const type = /\btype\s*=\s*"([^"]+)"/.exec(ph[1])?.[1] ?? 'body'
  if (type === 'title' || type === 'ctrTitle') return 'title'
  if (type === 'subTitle') return 'subTitle'
  return 'body'
}

/**
 * Paragraphs with their outline level and runs with their font size.
 *
 * `a:pPr@lvl` is 0-based in OOXML; we expose 1-based `level` so "level 1" means
 * the top of the bullet tree (0-based zeroes are easy to mistake for "no level").
 *
 * @param {string} block
 * @returns {SlideParagraph[]}
 */
export function readParagraphs(block) {
  const paragraphs = []
  for (const match of block.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const body = match[1]
    const lvlRaw = Number(/<a:pPr\b[^>]*\blvl\s*=\s*"(\d+)"/.exec(body)?.[1])
    const level = Number.isFinite(lvlRaw) ? Math.min(Math.max(lvlRaw, 0), 8) + 1 : 1
    const runs = []
    for (const runMatch of body.matchAll(/<a:r\b[^>]*>([\s\S]*?)<\/a:r>/g)) {
      const runBody = runMatch[1]
      const text = [...runBody.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)]
        .map((part) => decodeXml(part[1]))
        .join('')
      if (text === '') continue
      const rPr = /<a:rPr\b([^>]*)\/?>/.exec(runBody)
      const sz = Number(/\bsz\s*=\s*"(\d+)"/.exec(rPr?.[1] ?? '')?.[1])
      const bold = /\bb\s*=\s*"1"/.test(rPr?.[1] ?? '')
      runs.push({
        text,
        sizePt: Number.isFinite(sz) && sz > 0 ? sz / 100 : DEFAULT_FONT_PT,
        bold,
        sizeDefaulted: !(Number.isFinite(sz) && sz > 0),
      })
    }
    // Text that is not in an `<a:r>` (e.g. `<a:fld>`) still counts as content.
    if (runs.length === 0) {
      const loose = [...body.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((part) => decodeXml(part[1])).join('')
      if (loose.trim() !== '') runs.push({ text: loose, sizePt: DEFAULT_FONT_PT, bold: false, sizeDefaulted: true })
    }
    paragraphs.push({ level, runs, text: runs.map((run) => run.text).join('') })
  }
  return paragraphs
}

/** @param {string} value @returns {string} */
function decodeXml(value) {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * Slide paths in presentation order.
 *
 * @param {string} presentation presentation.xml text.
 * @param {Map<string, string>} rels rId -> target relative to `ppt/`.
 * @param {ZipArchive} zip
 * @returns {string[]}
 */
function slideOrder(presentation, rels, zip) {
  const list = /<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(presentation)
  const ordered = []
  if (list !== null) {
    for (const match of list[1].matchAll(/<p:sldId\b([^>]*)>/g)) {
      // `r:id` is the relationship id; the unqualified `id` is a numeric slide
      // id that only matters to PowerPoint's own bookkeeping.
      const key = /r:id\s*=\s*"([^"]+)"/.exec(match[1])?.[1]
      const target = key === undefined ? undefined : rels.get(key)
      if (target !== undefined) ordered.push(target)
    }
  }
  if (ordered.length > 0) return ordered.filter((entry) => zip.has(entry))
  // Fallback: natural order of whatever slide parts exist.
  return zip.matching(/^ppt\/slides\/slide\d+\.xml$/)
}

/**
 * Parse an OOXML relationships part.
 *
 * `Target` is relative to the directory of the part that owns the relationships
 * part (for `ppt/_rels/presentation.xml.rels` that is `ppt`), so the caller
 * passes that directory in.
 *
 * @param {string} xml
 * @param {string} baseDir Owner part directory, POSIX style (`ppt/slides`).
 * @returns {Map<string, string>} id -> archive path.
 */
export function parseRelationships(xml, baseDir = '') {
  const map = new Map()
  for (const match of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const attrs = match[1]
    const id = /Id\s*=\s*"([^"]+)"/.exec(attrs)?.[1]
    const target = /Target\s*=\s*"([^"]+)"/.exec(attrs)?.[1]
    const mode = /TargetMode\s*=\s*"([^"]+)"/.exec(attrs)?.[1]
    if (id === undefined || target === undefined) continue
    if (mode === 'External') continue
    map.set(id, resolvePartPath(target, baseDir))
  }
  return map
}

/**
 * Resolve a relationship target against a base directory.
 *
 * @param {string} target
 * @param {string} baseDir
 * @returns {string}
 */
export function resolvePartPath(target, baseDir) {
  if (target.startsWith('/')) return target.slice(1)
  const joined = baseDir === '' ? target : path.posix.join(baseDir, target)
  return path.posix.normalize(joined)
}

/** `ppt/slides/slide1.xml` -> `ppt/slides/_rels/slide1.xml.rels`. */
function slideRelationshipsPath(slidePath) {
  const dir = path.posix.dirname(slidePath)
  const base = path.posix.basename(slidePath)
  return `${dir}/_rels/${base}.rels`
}

/**
 * Turn `<a:blip r:embed="rId2">` references into archive-backed figures.
 *
 * @param {ZipArchive} zip
 * @param {{ src: string, offset: number }[]} refs
 * @param {Map<string, string>} rels
 * @param {string} baseDir Directory of the part that owns the rels.
 * @param {string[]} warnings
 * @returns {{ label: string, offset: number, ok: boolean, ext: string|null, data: Buffer|null, reason: string|null }[]}
 */
export function resolveImages(zip, refs, rels, baseDir, warnings) {
  const out = []
  for (const [index, ref] of refs.entries()) {
    const label = `fig-${String(index + 1).padStart(3, '0')}`
    const target = rels.get(ref.src) ?? (ref.src.startsWith('http') ? null : path.posix.normalize(path.posix.join(baseDir, ref.src)))
    if (target === null) {
      out.push({ label, offset: ref.offset, ok: false, ext: null, data: null, reason: 'external-reference' })
      continue
    }
    const ext = path.posix.extname(target).toLowerCase()
    if (!IMAGE_EXTENSIONS.has(ext)) {
      warnings.push(`figure ${target} has unsupported type ${ext || '(none)'}`)
      out.push({ label, offset: ref.offset, ok: false, ext: null, data: null, reason: `extension:${ext || 'none'}` })
      continue
    }
    const data = zip.read(target)
    if (data === null) {
      warnings.push(`figure ${target} is referenced but missing from the archive`)
      out.push({ label, offset: ref.offset, ok: false, ext: null, data: null, reason: 'missing-part' })
      continue
    }
    out.push({ label, offset: ref.offset, ok: true, ext: ext.slice(1), data, reason: null })
  }
  return out
}

/**
 * `docProps/core.xml` title, when the file has one.
 *
 * @param {ZipArchive} zip
 * @returns {string|null}
 */
function readCoreTitle(zip) {
  const core = zip.readText('docProps/core.xml')
  if (core === null) return null
  const match = /<dc:title>([\s\S]*?)<\/dc:title>/.exec(core)
  const title = match?.[1].replace(/<[^>]*>/g, '').trim() ?? ''
  return title === '' ? null : title
}

/** A slide label: its first non-empty line. */
function slideName(index, markup) {
  const flow = extractFlow(markup, { textTags: ['t'], blockTags: ['p'], collapseSpace: true })
  const line = firstLine(flow.text)
  return line === null ? `slide ${index + 1}` : line
}

/** First non-empty line of a text block. */
function firstLine(text) {
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed !== '') return trimmed
  }
  return null
}
