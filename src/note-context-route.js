import { readJsonBody, sendJson, sendMethodNotAllowed } from './http.js'

export const NOTE_CONTEXT_PATH = '/study-notes/note-context'

// The visible panel renews its entry every 2s, like the reader. Use the
// graph command's 10s grace period to allow for delayed requests and cleanup.
const VIEW_LEASE_MS = 10_000

export function createNoteContext(now = Date.now) {
  const views = new Map()
  const turns = new WeakMap()

  function prune(at) {
    for (const [key, view] of views) {
      if (view.expires <= at) views.delete(key)
    }
  }

  return {
    show(sessionId, viewId, noteId) {
      const at = now()
      prune(at)
      const key = JSON.stringify([sessionId, viewId])
      if (noteId === null) views.delete(key)
      else views.set(key, { sessionId, noteId, expires: at + VIEW_LEASE_MS })
    },
    capture(session, event) {
      if (event.type !== 'user/message' || event.data?.source?.kind !== 'user') return
      prune(now())
      const ids = new Set()
      for (const view of views.values()) {
        if (view.sessionId === session.id) ids.add(view.noteId)
      }
      // Bind the target when the user sends, even if they change tabs before
      // the model reads it. Multiple panes showing the same note agree.
      turns.set(session, {
        messageId: event.data.id,
        noteId: ids.size === 1 ? ids.values().next().value : null,
        ambiguous: ids.size > 1,
      })
    },
    forTurn(session) {
      const captured = turns.get(session)
      if (!captured) return null
      const latest = session.deriveMessages?.()?.findLast(
        (message) => message.role === 'user' && message.source?.kind === 'user',
      )
      return latest?.id === captured.messageId ? captured : null
    },
  }
}

export function createNoteContextHandler(db, context) {
  const revision = db.prepare('SELECT rev FROM notes WHERE id = ?')
  return async (req, res) => {
    if (req.method !== 'POST') return sendMethodNotAllowed(res, ['POST'])
    try {
      const { sessionId, viewId, noteId } = (await readJsonBody(req)) ?? {}
      const isId = (value) => typeof value === 'string' && value.trim() !== ''
      if (!isId(sessionId) || !isId(viewId) || (noteId !== null && !isId(noteId))) {
        sendJson(res, 400, { ok: false, error: '需要有效的会话、视图与笔记编号。' })
        return
      }
      const rev = noteId === null ? null : revision.get(noteId)?.rev ?? null
      context.show(sessionId, viewId, rev === null ? null : noteId)
      sendJson(res, 200, { ok: true, rev })
    } catch (error) {
      sendJson(res, error.statusCode ?? 500, { ok: false, error: '无法读取当前笔记。' })
    }
  }
}
