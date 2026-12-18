/**
 * The material endpoint: what the reader page (and anything else that shows a
 * book) reads to get real text instead of a placeholder.
 *
 *   GET /study-notes/material            → every registered material (no parse)
 *   GET /study-notes/material/<id>       → one book, parsed on demand, as JSON
 *   GET /study-notes/material/<id>?page=7→ one page only
 *   GET /study-notes/material/<id>?force=1 → ignore the parse cache
 *
 * Parsing is what makes this slow the first time (README §6.6: 643–920 ms for
 * the 8 MB reference textbook) and fast afterwards (19–22 ms from cache).
 *
 * @module study-notes/material-route
 */
import { sendJson, sendMethodNotAllowed, sendText, splitUrl } from './http.js'
import { materialPayload } from './material-api.js'
import { listMaterialsInOrder } from './order.js'

/** Same-origin path of the material resource. */
export const MATERIAL_PATH = '/study-notes/material'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, paths: ReturnType<typeof import('./paths.js').layout> }} deps
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createMaterialHandler(deps) {
  return async function handleMaterial(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD'])
      return
    }
    const { pathname, query } = splitUrl(req.url ?? '/')
    const rest = pathname.slice(MATERIAL_PATH.length).replace(/^\/+/, '')

    if (rest === '' && query.has('search')) {
      sendJson(res, 400, { ok: false, code: 'material-required' })
      return
    }

    if (rest === '') {
      // Reading order, not a database dump: positions come from the file name
      // when it states one, and everything unpositioned is last, flagged.
      sendJson(res, 200, { ok: true, materials: listMaterialsInOrder(deps.db) })
      return
    }

    let id
    try {
      id = decodeURIComponent(rest)
    } catch {
      sendText(res, 400, 'bad material id encoding')
      return
    }
    if (id.includes('/')) {
      sendText(res, 404, 'not found')
      return
    }

    const payload = materialPayload(deps.db, deps.paths, id, {
      search: query.has('search') ? query.get('search') : undefined,
      force: query.get('force') === '1' || query.get('force') === 'true',
      page: query.get('page') ?? null,
    })
    sendJson(res, payload.ok ? 200 : payload.code === 'unknown-material' ? 404 : 502, payload)
  }
}
