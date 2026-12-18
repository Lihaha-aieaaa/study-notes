import { randomUUID } from 'node:crypto'

import { readJsonBody, sendJson, sendMethodNotAllowed, splitUrl } from './http.js'

export const SIDEBAR_COMMAND_PATH = '/study-notes/sidebar-command'

// The sidebar polls at the reader's existing 2s cadence. Allow time to
// activate the tab, load its content and acknowledge what is visible.
const SIDEBAR_ACK_TIMEOUT_MS = 10_000

export function createSidebarCommands() {
  const pending = new Map()
  return {
    request(sessionId, target, signal) {
      if (signal?.aborted) return Promise.resolve({ ok: false, code: 'cancelled' })
      pending.get(sessionId)?.finish({ ok: false, code: 'superseded' })
      const command = { id: randomUUID(), ...target }
      return new Promise((resolve) => {
        const cancel = () => finish({ ok: false, code: 'cancelled' })
        const finish = (result) => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancel)
          pending.delete(sessionId)
          resolve(result)
        }
        const timer = setTimeout(() => finish({ ok: false, code: 'not-confirmed' }), SIDEBAR_ACK_TIMEOUT_MS)
        timer.unref()
        pending.set(sessionId, { command, finish })
        signal?.addEventListener('abort', cancel, { once: true })
      })
    },
    read(sessionId) {
      return pending.get(sessionId)?.command ?? null
    },
    acknowledge(sessionId, id, result) {
      const entry = pending.get(sessionId)
      if (!entry || entry.command.id !== id || entry.command.noteId !== result.noteId) return false
      if (result.noteId === undefined) entry.finish({ ok: true, hits: result.hits, drawn: result.drawn })
      else entry.finish(result.blocked ? { ok: false, code: 'unsaved-note' } : { ok: true })
      return true
    },
    dispose() {
      for (const entry of pending.values()) entry.finish({ ok: false, code: 'cancelled' })
    },
  }
}

export function createSidebarCommandHandler(commands) {
  return async (req, res) => {
    if (req.method === 'GET') {
      const { query } = splitUrl(req.url ?? '/')
      sendJson(res, 200, { command: commands.read(query.get('session')) })
      return
    }
    if (req.method !== 'POST') return sendMethodNotAllowed(res, ['GET', 'POST'])
    try {
      const { sessionId, id, hits, drawn, noteId, blocked } = (await readJsonBody(req)) ?? {}
      const valid = noteId === undefined
        ? Number.isInteger(hits) && hits >= 0 && Number.isInteger(drawn) && drawn >= hits
        : typeof noteId === 'string' && noteId !== '' && (blocked === undefined || typeof blocked === 'boolean')
      if (typeof sessionId !== 'string' || typeof id !== 'string' || !valid) {
        sendJson(res, 400, { ok: false, code: 'invalid-acknowledgement' })
        return
      }
      const ok = commands.acknowledge(sessionId, id, { hits, drawn, noteId, blocked })
      sendJson(res, ok ? 200 : 409, { ok })
    } catch (error) {
      sendJson(res, error.statusCode ?? 500, { ok: false, code: 'invalid-acknowledgement' })
    }
  }
}
