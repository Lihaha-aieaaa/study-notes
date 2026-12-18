/**
 * The selection endpoint — how a框选 in the reader reaches the Host, and the
 * only way a model tool ever learns what was selected.
 *
 *   GET    /study-notes/selection   → the live selection (or null)
 *   POST   /study-notes/selection   → record one, answer with its id
 *   DELETE /study-notes/selection   → forget it
 *
 * The contract the reader page (t4) implements:
 *
 * ```http
 * POST /study-notes/selection
 * content-type: application/json
 * { "text": "…原文…", "title": "人教…数学 八年级下册", "materialId": "3f9c…",
 *   "page": 42, "pageEnd": 42, "paraStart": 2, "paraEnd": 3, "blocks": 2,
 *   "images": ["3f9c…/fig-001.jpg"] }
 * → 200 { "ok": true, "selection": { "id": "s-…", "chars": 96, … } }
 * ```
 *
 * The response id is what `study_note_create` takes. Replacing or clearing the
 * selection invalidates the old id on purpose (design doc §4.13: an invalid
 * selection must fail loudly, never fall back to cached text).
 *
 * @module study-notes/selection-route
 */
import { badRequest, readJsonBody, sendJson, sendMethodNotAllowed, splitUrl } from './http.js'
import { SELECTION_EXPIRED_MESSAGE } from './selections.js'

/** Same-origin path of the reader selection resource. */
export const SELECTION_PATH = '/study-notes/selection'

/** Same-origin path of the graph (notes) selection resource. */
export const GRAPH_SELECTION_PATH = '/study-notes/graph-selection'

/**
 * @param {{ selections: ReturnType<typeof import('./selections.js').createSelectionStore> }} deps
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createSelectionHandler(deps) {
  return createSelectionHandlerFor({ store: deps.selections, path: SELECTION_PATH })
}

/**
 * The same handler, bound to another store and another path.
 *
 * The graph selection gets its own route (`/study-notes/graph-selection`) and
 * its own in-memory store: the two selections must not clear each other
 * (t4 acceptance), and a shared store would make them one.
 *
 * @param {{ store: { peek(): object|null, clear(id?: string): boolean, put(input: object): object }, path: string }} options
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createSelectionHandlerFor(options) {
  const store = options.store
  const routePath = options.path
  return async function handleSelection(req, res) {
    const { pathname } = splitUrl(req.url ?? '/')
    if (pathname !== routePath && pathname !== `${routePath}/`) {
      sendJson(res, 404, { ok: false, code: 'not-found' })
      return
    }
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        sendJson(res, 200, { ok: true, selection: store.peek() })
        return
      }
      if (req.method === 'DELETE') {
        const cleared = store.clear()
        sendJson(res, 200, { ok: true, cleared, selection: null })
        return
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          throw badRequest('expected a JSON object describing the selection')
        }
        const selection = store.put(body)
        sendJson(res, 200, { ok: true, selection })
        return
      }
      sendMethodNotAllowed(res, ['GET', 'HEAD', 'POST', 'DELETE'])
    } catch (error) {
      const status = Number(error?.statusCode) || 400
      const message = String(error?.message ?? error)
      // The expired-selection wording is a contract (§4.13); keep it verbatim
      // even on the HTTP edge so a client can show it unchanged.
      sendJson(res, status, {
        ok: false,
        code: message === SELECTION_EXPIRED_MESSAGE ? 'selection-expired' : 'bad-request',
        error: message,
      })
    }
  }
}
