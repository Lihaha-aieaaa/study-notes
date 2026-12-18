/**
 * Tiny shared helpers for the plugin's HTTP handlers.
 *
 * Every response this plugin writes is either HTML it rendered or JSON it
 * built — no template engine, no framework, no dependency. These helpers keep
 * the four route handlers from each rolling their own status/header habits.
 *
 * @module study-notes/http
 */

/** Refuse a JSON body bigger than this (a selection is text + a few refs). */
export const MAX_BODY_BYTES = 1024 * 1024

/**
 * Split a request URL into its pathname and query parameters.
 *
 * @param {string} url Raw `req.url`.
 * @returns {{ pathname: string, query: URLSearchParams }}
 */
export function splitUrl(url) {
  const raw = typeof url === 'string' && url !== '' ? url : '/'
  const questionMark = raw.indexOf('?')
  if (questionMark === -1) return { pathname: raw, query: new URLSearchParams() }
  return { pathname: raw.slice(0, questionMark), query: new URLSearchParams(raw.slice(questionMark + 1)) }
}

/**
 * Send a JSON response. `no-store` because these are live views of a database
 * the user is actively editing.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 * @returns {void}
 */
export function sendJson(res, status, payload) {
  if (res.headersSent) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} message
 * @returns {void}
 */
export function sendText(res, status, message) {
  if (res.headersSent) return
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(message)
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string[]} allow
 * @returns {void}
 */
export function sendMethodNotAllowed(res, allow) {
  if (res.headersSent) return
  res.writeHead(405, { allow: allow.join(', '), 'content-type': 'text/plain; charset=utf-8' })
  res.end('method not allowed')
}

/**
 * Read and parse a JSON request body.
 *
 * Rejects oversized and malformed bodies with a thrown error carrying
 * `statusCode`, so a handler does not have to distinguish them by message.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {{ maxBytes?: number }} [options]
 * @returns {Promise<unknown>} The parsed JSON value.
 */
export async function readJsonBody(req, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw badRequest(`request body is larger than ${maxBytes} bytes`, 413)
    chunks.push(chunk)
  }
  if (size === 0) return undefined
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(text)
  } catch {
    throw badRequest('request body is not valid JSON', 400)
  }
}

/**
 * @param {string} message
 * @param {number} statusCode
 * @returns {Error & { statusCode: number }}
 */
export function badRequest(message, statusCode = 400) {
  const error = new Error(message)
  error.statusCode = statusCode
  return error
}
