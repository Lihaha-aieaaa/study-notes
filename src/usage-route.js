/**
 * The usage endpoint: how many tokens this session has actually spent.
 *
 *   GET /study-notes/usage?session=<sessionId>
 *
 * The number comes from the Host, never from this plugin's own arithmetic over
 * text. See `src/usage.js` for the two seams and why "spent" and "pressure" are
 * different numbers.
 *
 * Status codes are chosen so the UI can tell "this is a real zero" from "I
 * cannot see it":
 *   - 200 + `ok: true`            the session is here; `spent` is authoritative
 *   - 400 + `code: missing-session` the caller forgot `?session=`
 *   - 404 + `code: unknown-session` this Host process does not hold that session
 * A broken `tokenMeter` is NOT an error status: `spent` is still real, and
 * `pressure.available: false` says exactly which half is missing.
 *
 * @module study-notes/usage-route
 */
import { sendJson, sendMethodNotAllowed, splitUrl } from './http.js'
import { USAGE_PATH, usageReport } from './usage.js'

/**
 * @param {{
 *   getAgent?: (sessionId: string) => any,
 *   getProjections?: () => any,
 *   getMeter?: () => any,
 * }} deps Seams resolved once at activation (`ctx.agents` /
 *   `ctx.sessionProjections` / `ctx.tokenMeter`), kept optional so a Host
 *   without them yields a readable "拿不到", not a crash.
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void}
 */
export function createUsageHandler(deps) {
  return function handleUsage(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendMethodNotAllowed(res, ['GET', 'HEAD'])
      return
    }
    const { query } = splitUrl(req.url ?? '/')
    const sessionId = query.get('session') ?? undefined
    const report = usageReport(deps, sessionId)
    if (report.ok) {
      sendJson(res, 200, report)
      return
    }
    sendJson(res, report.code === 'missing-session' ? 400 : 404, report)
  }
}

/** Re-exported so `reader.js` and tests import the path from one place. */
export { USAGE_PATH }
