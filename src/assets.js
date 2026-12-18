/**
 * Read-only HTTP route that serves extracted figures to the browser.
 *
 * Why this exists: the GenUI `image` component only loads browser-addressable
 * URLs — `http(s)` or a same-origin relative path — and explicitly refuses
 * `file:` / `data:` (genui skill, `image` component). So a figure pulled out
 * of a PDF cannot be handed to the conversation as a filesystem path; the
 * plugin must publish it over HTTP on the Host listener.
 *
 * Registration seam (verified against this Host): `ctx.webServer.register({
 * kind, path, handler })` — `WebRoute` = `{ kind: 'exact' | 'prefix', path,
 * handler(req, res) }`, returning a disposer. Duplicate (kind, path) throws.
 *
 * **Figure reference (the "资源编号")**: `<materialId>/<figure label>.<ext>`,
 * e.g. `3f9c0b1d2e4f5a6b/fig-001.jpg`. The extractor already writes figures
 * under `assets/<materialId>/` and yields exactly this relative path, so the
 * reference *is* the path inside the served root — one numbering scheme for
 * the database, the note, the tool result and the HTTP route. A note stores
 * references (`notes.images`), never filesystem paths, so the same note opens
 * on another machine with a different data directory.
 *
 * @module study-notes/assets
 */
import fs from 'node:fs'
import path from 'node:path'

import { ASSET_PREFIX, figureUrl } from './figure-ref.js'

export { ASSET_PREFIX, FIGURE_REF_PATTERN, figureRef, figureUrl } from './figure-ref.js'

/** Extensions that may be served, mapped to their Content-Type. */
export const ASSET_TYPES = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
})

/**
 * Resolve a figure reference to the file that may be served.
 *
 * Delegates to {@link resolveAssetFile}, so a reference gets the exact same
 * containment checks as any other asset request (prefix, decoding, NUL, `..`,
 * real path, extension allowlist). There is one fence, not two.
 *
 * @param {string} rootDir Absolute served root (`paths.assetsDir`).
 * @param {unknown} value Figure reference or asset URL.
 * @returns {string|null} Absolute file path, or null.
 */
export function resolveFigure(rootDir, value) {
  const url = figureUrl(value)
  return url === null ? null : resolveAssetFile(rootDir, url)
}

/**
 * Content-Type for a served file, from the allowlist only.
 *
 * @param {string} file Absolute or relative file name.
 * @returns {string|null}
 */
export function figureContentType(file) {
  return ASSET_TYPES[path.extname(String(file)).toLowerCase()] ?? null
}

/**
 * Map a request URL (or a bare path beginning with `ASSET_PREFIX`) to a file
 * inside `rootDir`, or `null` when the request must be refused.
 *
 * Refusal is the default: unknown prefix, non-allowlisted extension, any
 * percent-decoding that escapes the root, NUL bytes. The containment check is
 * done on the resolved real path, so a symlink planted inside the root cannot
 * widen the served surface.
 *
 * @param {string} rootDir Absolute directory allowed to be served.
 * @param {string} requestPath Raw path or full URL (`/study-notes/assets/a.png?x=1`).
 * @returns {string | null} Absolute file path, or null when refused.
 */
export function resolveAssetFile(rootDir, requestPath) {
  if (typeof requestPath !== 'string' || requestPath === '') return null
  let pathname = requestPath
  const schemeIndex = pathname.indexOf('://')
  if (schemeIndex !== -1) {
    // Absolute URL: drop scheme+authority, keep path?query.
    const afterAuthority = pathname.slice(pathname.indexOf('/', schemeIndex + 3))
    pathname = afterAuthority === '' ? '/' : afterAuthority
  }
  const query = pathname.search(/[?#]/)
  if (query !== -1) pathname = pathname.slice(0, query)

  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0')) return null

  const root = path.resolve(rootDir)
  const prefix = ASSET_PREFIX
  if (decoded !== prefix && !decoded.startsWith(`${prefix}/`)) return null

  const relative = decoded.slice(prefix.length).replace(/^\/+/, '')
  if (relative === '') return null
  if (relative.split('/').some((segment) => segment === '..' || segment === '')) return null

  const candidate = path.resolve(root, relative)
  const within = path.relative(root, candidate)
  if (within === '' || within.startsWith('..') || path.isAbsolute(within)) return null

  const ext = path.extname(candidate).toLowerCase()
  if (!Object.hasOwn(ASSET_TYPES, ext)) return null

  // Real-path check: a symlink inside the root must not point outside it.
  let real
  try {
    real = fs.realpathSync(candidate)
  } catch {
    return null
  }
  const realRoot = fs.realpathSync(root)
  const realWithin = path.relative(realRoot, real)
  if (realWithin === '' || realWithin.startsWith('..') || path.isAbsolute(realWithin)) return null

  let stat
  try {
    stat = fs.statSync(real)
  } catch {
    return null
  }
  if (!stat.isFile()) return null

  return real
}

/**
 * Build the `WebRoute['handler']` for the asset prefix.
 *
 * Responses are `immutable`-cached because asset file names are content
 * addressed by the extractor (book id + figure index); a changed figure gets a
 * new name. `HEAD` is answered without a body. Every other method is 405.
 *
 * @param {string} rootDir Absolute directory allowed to be served.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void}
 */
export function createAssetHandler(rootDir) {
  return function handleAsset(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
      res.end('method not allowed')
      return
    }
    const url = req.url ?? ''
    const file = resolveAssetFile(rootDir, url)
    if (file === null) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('not found')
      return
    }
    const ext = path.extname(file).toLowerCase()
    const headers = {
      'content-type': ASSET_TYPES[ext],
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      // Figures are data, never a document: forbid script execution even for
      // an SVG crafted by a hostile source file.
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, headers)
      res.end()
      return
    }
    const stream = fs.createReadStream(file)
    res.writeHead(200, headers)
    stream.on('error', () => res.destroy())
    stream.pipe(res)
  }
}
