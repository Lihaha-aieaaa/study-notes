/**
 * The reader page route, plus the one place that registers every Host route.
 *
 * Milestone 1 puts the reading surface in the **side** column and leaves the
 * conversation in the middle. The page is authored here (plain HTML + inline
 * JS, no build step, no framework) and served same-origin by the Host, so the
 * sidebar tab can simply iframe it and the page keeps full DOM control of the
 * text — which is what text selection ("框选") needs.
 *
 * Served from disk on every request on purpose: editing `web/reader.html` and
 * reloading the tab shows the change without reinstalling the bundle.
 *
 * @module study-notes/reader
 */
import fs from 'node:fs'
import path from 'node:path'

import { readJsonBody, sendJson, sendMethodNotAllowed } from './http.js'

import { ASSET_PREFIX, createAssetHandler } from './assets.js'
import { GRAPH_PATH, createGraphHandler } from './graph-route.js'
import { getMaterial } from './ingest/registry.js'
import { MATERIAL_PATH, createMaterialHandler } from './material-route.js'
import { NOTE_PATH } from './note-page.js'
import { createNoteHandler } from './note-route.js'
import { STUDY_MODE_PATH, createStudyModeHandler } from './study-mode-route.js'
import { QUIZ_PATH, createQuizHandler } from './quiz-route.js'
import { GRAPH_SELECTION_PATH, SELECTION_PATH, createSelectionHandler, createSelectionHandlerFor } from './selection-route.js'
import { USAGE_PATH, createUsageHandler } from './usage-route.js'

/** Same-origin path of the reader page. */
export const READER_PATH = '/study-notes/reader'

/** Read-only: the latest 「open this book at this page」 request of a session. */
export const OPEN_PATH = '/study-notes/open'

/**
 * Open requests: what the model asked the reader to show, per session.
 *
 * In memory on purpose (2026-11-08): it is a **doorbell**, not data. A restart
 * losing it costs nothing (the tool already returned the URL to the model), and
 * a durable table would be a second source of truth for "what is open".
 *
 * @param {{ limit?: number }} [options]
 */
export function createOpenRequests(options = {}) {
  // Reuse the previous doorbell's bound (50), now bounding requests rather than
  // silently evicting entire sessions. A full queue explicitly refuses new work.
  const limit = Number.isInteger(options.limit) && options.limit > 0 ? options.limit : 50
  const bySession = new Map()
  let seq = 0
  let size = 0
  return {
    record(sessionId, entry) {
      if (typeof sessionId !== 'string' || sessionId === '' || typeof entry?.url !== 'string' || entry.url === '' || size >= limit) return null
      const value = {
        seq: ++seq, url: entry.url, materialId: entry.materialId ?? null,
        page: Number.isInteger(entry.page) && entry.page > 0 ? entry.page : null,
        title: entry.title ?? null, at: Date.now(),
      }
      const queue = bySession.get(sessionId) ?? []
      queue.push(value)
      bySession.set(sessionId, queue)
      size += 1
      return value
    },
    pending(sessionId) { return (bySession.get(sessionId) ?? []).map(entry => ({ ...entry })) },
    acknowledge(sessionId, sequence) {
      const queue = bySession.get(sessionId)
      if (!queue?.length || queue[0].seq !== sequence) return false
      queue.shift()
      size -= 1
      if (queue.length === 0) bySession.delete(sessionId)
      return true
    },
  }
}

/** The process-wide doorbell the tool writes and the client polls. */
export const openRequests = createOpenRequests()

/** Static assets next to the reader page (`render.js`, `vendor/…`). */
export const WEB_ASSET_PATH = '/study-notes/web'

/** Only these file types may be served from `web/` (no source maps, no json). */
const WEB_ASSET_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  // pdf.js 的字体资源：没有它们，中文 PDF 会渲染成乱码/方块
  // （cmaps = 中文/日文/韩文编码映射，standard_fonts = 未内嵌字体时的替代字形）
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
}

/**
 * Serve the reader page's own assets.
 *
 * The page is authored as HTML + inline JS, but the Markdown renderer and the
 * vendored KaTeX live in separate files (2026-11-08). Without this route the
 * browser cannot load them at all — the subagent that wrote `web/render.js`
 * could only verify it in Node.
 *
 * Narrow on purpose: a fixed extension allowlist, `..` rejected, and the
 * resolved path must stay inside `web/`.
 *
 * @param {string} webDir Absolute path of the plugin's `web/` directory.
 */
export function createWebAssetHandler(webDir) {
  const root = path.resolve(webDir)
  return function handleWebAsset(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
      res.end('method not allowed')
      return
    }
    const pathname = String(req.url ?? '/').split('?')[0]
    const rest = pathname.slice(WEB_ASSET_PATH.length).replace(/^\/+/, '')
    let decoded
    try {
      decoded = decodeURIComponent(rest)
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('bad asset path encoding')
      return
    }
    const type = WEB_ASSET_TYPES[path.extname(decoded).toLowerCase()]
    const file = path.resolve(root, decoded)
    // Reject `..` (the resolve above already collapsed it) and anything that
    // escaped the directory, plus any extension that is not on the list.
    if (decoded === '' || type === undefined || !file.startsWith(root + path.sep)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    let stat
    try {
      stat = fs.statSync(file)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    if (!stat.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('not found')
      return
    }
    res.writeHead(200, {
      'content-type': type,
      'content-length': String(stat.size),
      // Vendored files are versioned by path; revalidate cheaply instead of
      // caching hard, so editing `render.js` during development shows up.
      'cache-control': 'no-cache',
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    fs.createReadStream(file).pipe(res)
  }
}

/** `/study-notes/material/<id>/file` — the bytes, for the browser's own viewer. */
export const MATERIAL_FILE_SUFFIX = '/file'

/** Only these formats have a "原版" worth looking at (2026-11-08 ruling). */
const RAW_VIEW_FORMATS = new Set(['pdf'])

/** Content types we are willing to hand to an iframe. */
const RAW_CONTENT_TYPE = { pdf: 'application/pdf' }

/**
 * Parse a single `Range: bytes=a-b` header.
 *
 * Only the single-range form a PDF viewer actually sends is supported; any
 * other shape returns `null` and the whole file is served (200), which is what
 * the HTTP spec allows for an unrangeable request.
 *
 * @param {string|undefined} header
 * @param {number} size
 * @returns {{ start: number, end: number }|null}
 */
export function parseByteRange(header, size) {
  if (typeof header !== 'string') return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return null
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return null
  let start
  let end
  if (rawStart === '') {
    // `bytes=-N` — the last N bytes.
    const length = Number(rawEnd)
    if (!Number.isFinite(length) || length <= 0) return null
    start = Math.max(0, size - length)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null
  return { start, end: Math.min(end, size - 1) }
}

/**
 * Serve the **original bytes** of one registered material.
 *
 * Deliberately narrow: GET/HEAD only, PDF only, and the file that gets served
 * is the one the database registered — the id in the URL is never turned into
 * a path, so a traversal attempt (`../`) cannot reach the filesystem. A row
 * whose `path` moved is reported as 410 rather than silently re-resolved.
 *
 * @param {{ db: import('node:sqlite').DatabaseSync }} deps
 */
export function createMaterialFileHandler(deps) {
  return async function handleMaterialFile(req, res, id) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
      res.end('method not allowed')
      return
    }
    const row = getMaterial(deps.db, id)
    if (row === undefined || row === null) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('unknown material')
      return
    }
    const format = String(row.format ?? '').toLowerCase()
    if (!RAW_VIEW_FORMATS.has(format)) {
      // A reflowed format has no "原版": say so instead of pretending.
      res.writeHead(415, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('this material has no original-layout view; read the reflowed text instead')
      return
    }
    const file = path.resolve(String(row.path ?? ''))
    let handle
    let stat
    try {
      handle = await fs.promises.open(file, 'r')
      stat = await handle.stat({ bigint: true })
      if (!stat.isFile()) throw new Error('not a regular file')
    } catch {
      await handle?.close()
      res.writeHead(410, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('the registered file is gone')
      return
    }
    if (res.destroyed) {
      await handle.close()
      return
    }
    // Match the validator and the bytes to the same open descriptor. An
    // atomic replacement must never mix chunks from different revisions.
    const etag = `"${[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(value => value.toString(16)).join('-')}"`
    const size = Number(stat.size)
    const ifRange = req.headers['if-range']
    const range = ifRange === undefined || ifRange === etag ? parseByteRange(req.headers.range, size) : null
    const headers = {
      'content-type': RAW_CONTENT_TYPE[format] ?? 'application/octet-stream',
      'accept-ranges': 'bytes',
      'cache-control': 'private, max-age=0, must-revalidate',
      'content-disposition': 'inline',
      etag,
      'content-length': String(range === null ? size : range.end - range.start + 1),
    }
    if (range !== null) headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`
    res.writeHead(range === null ? 200 : 206, headers)
    if (req.method === 'HEAD') {
      await handle.close()
      res.end()
      return
    }
    const stream = handle.createReadStream(range ?? {})
    res.once('close', () => stream.destroy())
    stream.once('error', error => res.destroy?.(error))
    stream.pipe(res)
  }
}

/**
 * Build the handler that answers everything under `READER_PATH`.
 *
 * A `prefix` route (not `exact`) so a book id, a chapter anchor or a query
 * string all land on the same page: `/study-notes/reader`, `/study-notes/reader/book-1`.
 *
 * @param {string} htmlPath Absolute path of `web/reader.html`.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void}
 */
export function createReaderHandler(htmlPath) {
  return function handleReader(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
      res.end('method not allowed')
      return
    }
    let html
    try {
      html = fs.readFileSync(htmlPath, 'utf8')
    } catch {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end(`study-notes reader page is missing at ${htmlPath}`)
      return
    }
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      // No caching: this is a development surface in milestone 1.
      'cache-control': 'no-store',
    })
    if (req.method === 'HEAD') res.end()
    else res.end(html)
  }
}

/**
 * Register every Host route on the browser HTTP carrier.
 *
 * `ctx.webServer.register(route)` returns the disposer; duplicate
 * (kind, path) throws, so the paths below must stay distinct. The prefixes are
 * disjoint by construction (`/assets`, `/reader`, `/note`, `/material`, …);
 * the two selections and the usage endpoint are `exact` routes.
 *
 * Order matters for the tests only; the Host matches on (kind, path).
 *
 * @param {{ register(route: { kind: 'exact'|'prefix', path: string, handler: Function }): () => void }} webServer
 * @param {{
 *   htmlPath: string,
 *   assetsDir: string,
 *   db: import('node:sqlite').DatabaseSync,
 *   paths: ReturnType<typeof import('./paths.js').layout>,
 *   selections: ReturnType<typeof import('./selections.js').createSelectionStore>,
 *   noteSelections: ReturnType<typeof import('./graph-selection.js').createNoteSelectionStore>,
 *   getAgent?: (sessionId: string) => any,
 *   getProjections?: () => any,
 *   getMeter?: () => any,
 *   now?: () => string,
 * }} deps
 * @returns {() => void} Disposer removing every route.
 */
export function registerHostRoutes(webServer, deps) {
  const disposers = [
    webServer.register({ kind: 'prefix', path: ASSET_PREFIX, handler: createAssetHandler(deps.assetsDir) }),
    webServer.register({ kind: 'prefix', path: READER_PATH, handler: createReaderHandler(deps.htmlPath) }),
    // The page's own assets (render.js, vendored KaTeX). `deps.htmlPath` points
    // at `web/reader.html`, so the directory is its parent.
    // Per-session pending opens; reads never consume, POST acknowledges one head.
    webServer.register({
      kind: 'prefix',
      path: OPEN_PATH,
      handler: async (req, res) => {
        const url = new URL(String(req.url ?? '/'), 'http://localhost')
        const sessionId = url.searchParams.get('session') ?? ''
        if (req.method === 'GET' || req.method === 'HEAD') {
          res.setHeader?.('cache-control', 'no-store')
          return sendJson(res, 200, { ok: true, requests: openRequests.pending(sessionId) })
        }
        if (req.method !== 'POST') return sendMethodNotAllowed(res, ['GET', 'HEAD', 'POST'])
        try {
          const body = await readJsonBody(req)
          if (!sessionId || !Number.isInteger(body?.seq) || body.seq < 1) return sendJson(res, 400, { ok: false, code: 'invalid-acknowledgement' })
          const ok = openRequests.acknowledge(sessionId, body.seq)
          sendJson(res, ok ? 200 : 409, { ok })
        } catch (error) {
          sendJson(res, error.statusCode ?? 400, { ok: false, code: 'invalid-acknowledgement' })
        }
      },
    }),
    webServer.register({
      kind: 'prefix',
      path: WEB_ASSET_PATH,
      handler: createWebAssetHandler(path.dirname(deps.htmlPath)),
    }),
    webServer.register({
      kind: 'prefix',
      path: NOTE_PATH,
      handler: createNoteHandler({ db: deps.db, paths: deps.paths, now: deps.now, gc: deps.gc }),
    }),
    webServer.register({
      kind: 'prefix',
      path: STUDY_MODE_PATH,
      handler: createStudyModeHandler({ store: deps.studyMode.store, skillsDir: deps.studyMode.skillsDir }),
    }),
    // One prefix, two answers: `<id>/file` serves the original bytes (for the
    // browser's own PDF viewer); everything else stays the JSON payload.
    (() => {
      const jsonHandler = createMaterialHandler({ db: deps.db, paths: deps.paths, gc: deps.gc })
      const fileHandler = createMaterialFileHandler({ db: deps.db })
      return webServer.register({
        kind: 'prefix',
        path: MATERIAL_PATH,
        handler: (req, res) => {
          const url = String(req.url ?? '/')
          const pathname = url.split('?')[0]
          if (pathname.endsWith(MATERIAL_FILE_SUFFIX)) {
            const rawId = pathname.slice(MATERIAL_PATH.length, -MATERIAL_FILE_SUFFIX.length).replace(/^\/+/, '')
            let id
            try {
              id = decodeURIComponent(rawId)
            } catch {
              res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('bad material id encoding')
              return
            }
            if (id === '' || id.includes('/')) {
              res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
              res.end('not found')
              return
            }
            return fileHandler(req, res, id)
          }
          return jsonHandler(req, res)
        },
      })
    })(),
    // The two selections are deliberately different seats on purpose: they
    // must not clear each other (t4 acceptance), so they are two stores, two
    // paths, two chips.
    webServer.register({ kind: 'exact', path: SELECTION_PATH, handler: createSelectionHandler({ selections: deps.selections }) }),
    webServer.register({
      kind: 'exact',
      path: GRAPH_SELECTION_PATH,
      handler: createSelectionHandlerFor({ store: deps.noteSelections, path: GRAPH_SELECTION_PATH }),
    }),
    webServer.register({ kind: 'prefix', path: QUIZ_PATH, handler: createQuizHandler({ db: deps.db, now: deps.now }) }),
    webServer.register({
      kind: 'prefix',
      path: GRAPH_PATH,
      handler: createGraphHandler({ db: deps.db, paths: deps.paths }),
    }),
    // Token usage is read live from the Host on every request on purpose:
    // caching it would mean showing a number the Host no longer stands behind.
    webServer.register({
      kind: 'exact',
      path: USAGE_PATH,
      handler: createUsageHandler({ getAgent: deps.getAgent, getProjections: deps.getProjections, getMeter: deps.getMeter }),
    }),
  ]
  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
