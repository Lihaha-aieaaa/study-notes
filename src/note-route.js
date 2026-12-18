/**
 * The note HTTP surface: one prefix owns the note page, its JSON twin, and
 * the edit/delete verbs.
 *
 *   GET    /study-notes/note                 → JSON list (query / tag / limit)
 *   GET    /study-notes/note/<id>            → the note page (HTML)
 *   GET    /study-notes/note/<id>?format=json→ the same note as JSON
 *   PUT    /study-notes/note/<id>            → edit (records who changed what)
 *   POST   /study-notes/note/<id>/revert     → restore the model's own draft
 *   DELETE /study-notes/note/<id>            → delete
 *
 * One prefix, not `/note/<id>` plus `/notes` — the Host matches routes by
 * prefix, so `/study-notes/note` and `/study-notes/notes` would be one
 * accidental startswith collision waiting to happen.
 *
 * @module study-notes/note-route
 */
import { getNote } from './db.js'
import { badRequest, readJsonBody, sendJson, sendMethodNotAllowed, sendText, splitUrl } from './http.js'
import { figureCardsFor } from './figure-cards.js'
import { getMaterial } from './ingest/registry.js'
import { NOTE_PATH, escapeHtml, renderNotePage } from './note-page.js'
import { NoteRevisionConflictError, deleteNote, listTags, readNote, recordEvent, searchNotes, updateNote } from './notes.js'
import { readingOrderPage } from './order.js'
import { listQuizSets } from './quizzes.js'
import { relatedQuestionsFor } from './questions.js'
import {
  InvalidRevisionError,
  NoModelDraftError,
  RevisionNotFoundError,
  listRevisions,
  modelDraftState,
  readRevision,
  restoreRevision,
  revertToModelDraft,
} from './revisions.js'

/** Content-Security-Policy for the note page: images from us, no script. */
const NOTE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

/**
 * Build the handler for everything under {@link NOTE_PATH}.
 *
 * @param {{
 *   db: import('node:sqlite').DatabaseSync,
 *   paths?: ReturnType<typeof import('./paths.js').layout>,
 *   now?: () => string,
 * }} deps
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createNoteHandler(deps) {
  const now = deps.now ?? (() => new Date().toISOString())

  return async function handleNote(req, res) {
    const { pathname, query } = splitUrl(req.url ?? '/')
    const rest = pathname.slice(NOTE_PATH.length).replace(/^\/+/, '')
    try {
      if (rest === '') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendMethodNotAllowed(res, ['GET', 'HEAD'])
          return
        }
        // `?order=reading` is the three-level order the user fixed
        // (material order → page → paragraph start); the default stays
        // "recently updated" for search results, which is a different question.
        if ((query.get('order') ?? '') === 'reading') {
          // t67：这条路径原来静默 `slice(0, 500)`。现在把总数与返回数一起给。
          const page = readingOrderPage(deps.db, {
            materialId: query.get('materialId') ?? undefined,
            limit: query.get('limit') ?? undefined,
            now: now(),
          })
          sendJson(res, 200, {
            ok: true,
            order: 'reading',
            materialId: query.get('materialId') ?? '',
            notes: page.notes,
            total: page.total,
            returned: page.returned,
            truncated: page.truncated,
            note: page.note,
            tags: listTags(deps.db),
          })
          return
        }
        // t67：`?materialId=` 原来被**静默忽略**——100 行里混着 3 个资料的笔记。
        // 现在它真的生效（下沉到 SQL 的 `source_material_id` 条件），并且返回
        // `total` / `returned` / `truncated` 三个读数，界面能显示「共 N 显示 M」。
        const page = searchNotes(deps.db, {
          query: query.get('query') ?? query.get('q') ?? '',
          tag: query.get('tag') ?? '',
          sourceMaterialId: query.get('materialId') ?? '',
          limit: query.get('limit') ?? undefined,
        })
        sendJson(res, 200, {
          ok: true,
          materialId: query.get('materialId') ?? '',
          notes: page.notes,
          total: page.total,
          returned: page.returned,
          truncated: page.truncated,
          note: page.note,
          tags: listTags(deps.db),
        })
        return
      }

      let id = decodeURIComponent(rest)
      // `/<id>/revert` is the one sub-resource of a note: restoring a version.
      // It is parsed here (not as a second prefix route) so the note prefix
      // keeps owning the whole note surface.
      //
      // t134：body 里带 `{ rev }` 就恢复**那一版**；不带就跟以前一样回到模型原稿。
      let subresource = ''
      const slash = id.lastIndexOf('/')
      if (slash !== -1) {
        subresource = id.slice(slash + 1)
        id = id.slice(0, slash)
      }
      if (id === '' || id.includes('/')) {
        sendText(res, 404, 'not found')
        return
      }
      if (subresource === 'revert') {
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, ['POST'])
          return
        }
        // 空 body / 没有 body 都是合法的（老调用方就没传过东西）。
        // 没 body 时 `readJsonBody` 回 undefined（老调用方就是这样）。
        const payload = await readJsonBody(req)
        const hasPayload = payload !== undefined && payload !== null
        if (hasPayload && (typeof payload !== 'object' || Array.isArray(payload))) {
          throw badRequest('expected a JSON object like {"rev": 2} (or no body at all)')
        }
        const wantsRevision = hasPayload && Object.hasOwn(payload, 'rev')
        try {
          const result = wantsRevision
            ? restoreRevision(deps.db, id, payload.rev, { now: now() })
            : revertToModelDraft(deps.db, id, { now: now() })
          if (result === null) {
            sendJson(res, 404, { ok: false, code: 'unknown-note', error: `没有这张笔记：${id}` })
            return
          }
          deps.gc?.afterWrite?.()
          const restored = readNote(deps.db, id)
          sendJson(res, 200, { ok: true, note: restored, revision: result })
        } catch (error) {
          if (error instanceof NoModelDraftError) {
            sendJson(res, 409, { ok: false, code: error.code, error: error.message })
            return
          }
          // 越界不静默：说清现在是第几版到第几版。
          if (error instanceof RevisionNotFoundError) {
            sendJson(res, 404, { ok: false, code: error.code, error: error.message, range: error.range })
            return
          }
          if (error instanceof InvalidRevisionError) {
            sendJson(res, 400, { ok: false, code: error.code, error: error.message })
            return
          }
          throw error
        }
        return
      }
      if (subresource !== '') {
        sendText(res, 404, 'not found')
        return
      }

      if (req.method === 'PUT' || req.method === 'PATCH') {
        const body = await readJsonBody(req)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          throw badRequest('expected a JSON object with title / body / tags')
        }
        if (body.rev !== undefined && (!Number.isSafeInteger(body.rev) || body.rev < 1)) {
          throw badRequest('笔记版本必须是正整数。')
        }
        const updated = updateNote(deps.db, id, body, { actor: 'user', now: now(), expectedRev: body.rev })
        if (updated === undefined) {
          sendJson(res, 404, { ok: false, code: 'unknown-note', error: `没有这张笔记：${id}` })
          return
        }
        // t59：写完把闲置清理推后（只有一个 setTimeout，不堆叠）。
        deps.gc?.afterWrite?.()
        sendJson(res, 200, { ok: true, note: updated, revision: updated.revision ?? null })
        return
      }

      if (req.method === 'DELETE') {
        const removed = deleteNote(deps.db, id)
        // t59：删完立刻清一次（这张 note 引用的图可能就此没人用了）。
        if (removed) deps.gc?.afterDelete?.()
        sendJson(res, removed ? 200 : 404, { ok: removed, noteId: id, deleted: removed })
        return
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendMethodNotAllowed(res, ['GET', 'HEAD', 'PUT', 'DELETE'])
        return
      }

      const note = readNote(deps.db, id)
      if (note === undefined) {
        if ((query.get('format') ?? '') === 'json' || wantsJson(req)) {
          sendJson(res, 404, { ok: false, code: 'unknown-note', error: `没有这张笔记：${id}` })
        } else {
          res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
          res.end(
            `<!doctype html><meta charset="utf-8" /><title>笔记不存在</title><p style="font:15px/1.6 system-ui;padding:24px">没有这张笔记：${escapeHtml(id)}</p>`,
          )
        }
        return
      }

      // Opening a note is a "view" in the event log, with the actor recorded
      // (§4.12.2). It is cheap and it is what the review scheduler reads later.
      if (query.get('refresh') !== '1') {
        recordEvent(deps.db, note.id, 'view', { actor: 'user', result: 'note-page', now: now() })
      }

      if ((query.get('format') ?? '') === 'json' || wantsJson(req)) {
        sendJson(res, 200, { ok: true, ...noteDetail(deps, note) })
        return
      }

      const html = renderNotePage(note, { today: now() })
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': NOTE_CSP,
      })
      if (req.method === 'HEAD') res.end()
      else res.end(html)
    } catch (error) {
      if (error instanceof NoteRevisionConflictError) {
        sendJson(res, 409, { ok: false, code: 'revision-conflict', error: error.message })
        return
      }
      const status = Number(error?.statusCode) || 500
      sendJson(res, status, { ok: false, code: status === 500 ? 'internal-error' : 'bad-request', error: String(error?.message ?? error) })
    }
  }
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
function wantsJson(req) {
  const accept = String(req.headers?.accept ?? '')
  return accept.includes('application/json') && !accept.includes('text/html')
}

function pdfExcerptFor(db, note, material) {
  const { materialId, page, pageEnd, paraStart, paraEnd, selectionId } = note.source
  if (material?.format !== 'pdf' || !selectionId || note.sources.length !== 1
    || !Number.isInteger(page) || page < 1 || page !== pageEnd || paraStart !== null || paraEnd !== null) return null

  // The editable source list may have been replaced. The original columns
  // belong to the same create operation as revision 1.
  const original = getNote(db, note.id)
  if (original?.selection_id !== selectionId || original.source_material_id !== materialId
    || original.source_page !== page || original.source_page_end !== page
    || original.source_para_start !== null || original.source_para_end !== null) return null
  const revision = readRevision(db, note.id, 1)
  if (revision?.action !== 'create' || !revision.body?.trim()) return null
  const source = db.prepare('SELECT quote_text FROM note_sources WHERE note_id = ? AND ord = 0').get(note.id)
  return { materialId, page, text: source?.quote_text ?? revision.body }
}

/**
 * Everything the panel needs to draw one note, in one response.
 *
 * Kept out of `readNote()` on purpose: `readNote` is what the model tools get,
 * and a tool result does not need the revision list or the quiz history. One
 * request for the panel, one projection for the model, same underlying rows.
 *
 * @param {{ db: import('node:sqlite').DatabaseSync, paths?: ReturnType<typeof import('./paths.js').layout> }} deps
 * @param {object} note Projected note (`readNote`).
 * @returns {{ note: object, figures: object[], revisions: object[], modelDraft: object, quizSets: object[] }}
 */
export function noteDetail(deps, note) {
  const figures = deps.paths === undefined ? [] : figureCardsFor(deps.db, deps.paths, note)
  const material = note.source.materialId === null ? undefined : getMaterial(deps.db, note.source.materialId)
  const materials = new Map([[note.source.materialId, material]])
  const enrichSource = (source) => {
    if (!materials.has(source.materialId)) materials.set(source.materialId, getMaterial(deps.db, source.materialId))
    return { ...source, materialTitle: materials.get(source.materialId)?.title ?? null }
  }
  const parts = (note.parts ?? []).map(enrichSource)
  const sources = (note.sources ?? []).map(enrichSource)
  return {
    note: {
      ...note,
      // The figure cards show "书名 · P.42"; the book title lives in the
      // materials row, so it is resolved here rather than in the browser.
      bookTitle: material?.title ?? null,
      sources,
      parts,
      pdfExcerpt: pdfExcerptFor(deps.db, note, material),
    },
    figures,
    revisions: listRevisions(deps.db, note.id, { limit: 50 }),
    modelDraft: modelDraftState(deps.db, note),
    quizSets: listQuizSets(deps.db, note.id),
    // t57：note 侧的相关题目清单（自动生成，只有 id/标题/角度/href）。
    // 刻意**不带**做过几次、答对几次——那是排期数据，不是展示。
    relatedQuestions: relatedQuestionsFor(deps.db, note.id),
  }
}
