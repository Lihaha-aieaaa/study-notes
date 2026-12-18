/**
 * EPUB extraction.
 *
 * An EPUB is a zip whose reading order is declared twice: `META-INF/container.xml`
 * points at the OPF package document, and the OPF `<spine>` lists the chapters
 * in order. We follow exactly that (never the archive order, which is arbitrary)
 * and skip `linear="no"` parts, which by spec are not part of the reading flow.
 *
 * One "page" of the result is one spine document (a chapter). Figures come from
 * the chapter's own `<img>`/`<image>`/`<svg>` tags resolved against the chapter
 * path; a formula is MathML `<math>` (`[公式]`), which browsers and the reader
 * would otherwise show as a pile of tags.
 *
 * @module study-notes/ingest/epub
 */

import path from 'node:path'

import { attributeOf, extractFlow } from './markup.js'
import { ZipArchive } from './zip.js'

/** Media extensions we can serve as figures. */
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])

/**
 * @typedef {object} ExtractedPage
 * @property {number} index
 * @property {string} name
 * @property {string} text
 * @property {number} chars
 * @property {{ image: number, formula: number, unmapped: number }} placeholders
 * @property {{ label: string, offset: number, ok: boolean, ext: string|null, data: Buffer|null, reason: string|null }[]} images
 */

/**
 * Extract every spine document.
 *
 * @param {Buffer} buffer
 * @returns {{ pages: ExtractedPage[], title: string|null, warnings: string[] }}
 */
export function extractEpub(buffer) {
  const zip = ZipArchive.open(buffer)
  const warnings = []
  const container = zip.readText('META-INF/container.xml')
  if (container === null) throw new Error('epub: META-INF/container.xml is missing (not an EPUB?)')
  const opfPath = rootFilePath(container)
  if (opfPath === null) throw new Error('epub: container.xml names no rootfile')
  const opf = zip.readText(opfPath)
  if (opf === null) throw new Error(`epub: ${opfPath} is declared but missing from the archive`)
  const opfDir = path.posix.dirname(opfPath) === '.' ? '' : path.posix.dirname(opfPath)

  const manifest = parseManifest(opf, opfDir)
  const metadata = parseMetadata(opf)
  const spine = parseSpine(opf)
  if (spine.length === 0) warnings.push('epub: the spine lists no documents')

  const pages = []
  for (const itemRef of spine) {
    const item = manifest.get(itemRef.idref)
    if (item === undefined) {
      warnings.push(`epub: spine references unknown manifest id ${itemRef.idref}`)
      continue
    }
    if (item.mediaType !== undefined && !/xhtml|html|xml/.test(item.mediaType)) {
      // Images / fonts in the spine are legal but carry no text.
      continue
    }
    const markup = zip.readText(item.path)
    if (markup === null) {
      warnings.push(`epub: ${item.path} is listed but missing from the archive`)
      continue
    }
    const flow = extractFlow(markup, {
      textTags: null,
      skipTags: ['head', 'script', 'style', 'nav'],
      formulaTags: ['math'],
      imageTags: ['img', 'image', 'svg'],
      blockTags: ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'blockquote', 'section', 'pre', 'figcaption'],
      breakTags: ['br', 'hr'],
      collapseSpace: true,
    })
    const chapterDir = path.posix.dirname(item.path) === '.' ? '' : path.posix.dirname(item.path)
    const images = resolveImages(zip, flow.images, chapterDir, warnings)
    pages.push({
      index: pages.length + 1,
      name: chapterName(markup, item.path),
      href: item.path,
      text: flow.text,
      chars: flow.chars,
      placeholders: flow.placeholders,
      images,
    })
  }
  return { pages, title: metadata.title, warnings }
}

/**
 * The OPF path from `container.xml`.
 *
 * @param {string} xml
 * @returns {string|null}
 */
export function rootFilePath(xml) {
  const match = /<rootfile\b([^>]*)\/?>/.exec(xml)
  if (match === null) return null
  return attributeOf(match[1], ['full-path']) || null
}

/**
 * `<manifest>` -> id -> { path, mediaType }.
 *
 * @param {string} opf
 * @param {string} opfDir
 * @returns {Map<string, { path: string, mediaType: string|undefined }>}
 */
export function parseManifest(opf, opfDir) {
  const map = new Map()
  const section = /<manifest\b[^>]*>([\s\S]*?)<\/manifest>/.exec(opf)
  if (section === null) return map
  for (const match of section[1].matchAll(/<item\b([^>]*)\/?>/g)) {
    const id = attributeOf(match[1], ['id'])
    const href = attributeOf(match[1], ['href'])
    if (id === '' || href === '') continue
    const mediaType = attributeOf(match[1], ['media-type']) || undefined
    const decoded = safeDecode(href).split('#')[0]
    map.set(id, { path: resolveHref(decoded, opfDir), mediaType })
  }
  return map
}

/**
 * `<spine>` -> ordered itemrefs.
 *
 * @param {string} opf
 * @returns {{ idref: string, linear: boolean }[]}
 */
export function parseSpine(opf) {
  const section = /<spine\b[^>]*>([\s\S]*?)<\/spine>/.exec(opf)
  if (section === null) return []
  const out = []
  for (const match of section[1].matchAll(/<itemref\b([^>]*)\/?>/g)) {
    const idref = attributeOf(match[1], ['idref'])
    if (idref === '') continue
    const linear = attributeOf(match[1], ['linear']).toLowerCase() !== 'no'
    if (!linear) continue
    out.push({ idref, linear })
  }
  return out
}

/**
 * Dublin Core metadata we can use.
 *
 * @param {string} opf
 * @returns {{ title: string|null, creator: string|null, language: string|null }}
 */
export function parseMetadata(opf) {
  const read = (tag) => {
    const match = new RegExp(`<dc:${tag}\\b[^>]*>([\\s\\S]*?)</dc:${tag}>`).exec(opf)
    if (match === null) return null
    const value = match[1].replace(/<[^>]*>/g, '').trim()
    return value === '' ? null : value
  }
  return { title: read('title'), creator: read('creator'), language: read('language') }
}

/**
 * Turn `src` references into archive paths.
 *
 * @param {ZipArchive} zip
 * @param {{ src: string, offset: number }[]} refs
 * @param {string} baseDir
 * @param {string[]} warnings
 * @returns {{ label: string, offset: number, ok: boolean, ext: string|null, data: Buffer|null, reason: string|null }[]}
 */
export function resolveImages(zip, refs, baseDir, warnings) {
  const out = []
  for (const [index, ref] of refs.entries()) {
    const label = `fig-${String(index + 1).padStart(3, '0')}`
    if (ref.src === '') {
      out.push({ label, offset: ref.offset, ok: false, ext: null, data: null, reason: 'no-source' })
      continue
    }
    if (/^[a-z]+:/i.test(ref.src)) {
      out.push({ label, offset: ref.offset, ok: false, ext: null, data: null, reason: 'external-reference' })
      continue
    }
    const target = resolveHref(safeDecode(ref.src).split('#')[0], baseDir)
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
 * Resolve a relative href against a base directory inside the archive.
 *
 * @param {string} href
 * @param {string} baseDir
 * @returns {string}
 */
export function resolveHref(href, baseDir) {
  if (href.startsWith('/')) return href.slice(1)
  const joined = baseDir === '' ? href : path.posix.join(baseDir, href)
  return path.posix.normalize(joined)
}

/** `decodeURIComponent` that survives a broken escape. */
function safeDecode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/**
 * Chapter label: the document's `<title>`, else its first line, else its path.
 *
 * @param {string} markup
 * @param {string} href
 * @returns {string}
 */
function chapterName(markup, href) {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(markup)
  if (title !== null) {
    const value = title[1].replace(/<[^>]*>/g, '').trim()
    if (value !== '') return value
  }
  const flow = extractFlow(markup, {
    textTags: null,
    skipTags: ['head', 'script', 'style', 'nav'],
    formulaTags: ['math'],
    imageTags: ['img', 'image', 'svg'],
    blockTags: ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li'],
  })
  for (const line of flow.text.split('\n')) {
    if (line.trim() !== '') return line.trim()
  }
  return href
}
