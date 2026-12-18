/**
 * The material registry: a path, never a copy.
 *
 * Design doc §4 («登记资料路径（不搬文件）»): the plugin records **where** a book
 * lives and nothing else. The only bytes it ever writes are extracted text
 * (cache) and extracted figures (`assets/`); the original file is opened
 * read-only, hashed before and after parsing, and never duplicated.
 *
 * `materials.path` is the absolute path and is unique. A newly registered
 * file normally gets a path-derived id. Relinking can keep that id at a new
 * location, so subsequent registrations look up the path first.
 *
 * @module study-notes/ingest/registry
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { rebindMaterialReferences } from '../db.js'
import { inferMetadata } from './metadata.js'

/**
 * Stable id for a material path (independent of file content, so a book keeps
 * its id while its bytes change — the content hash is stored next to it).
 *
 * @param {string} filePath
 * @returns {string}
 */
export function materialId(filePath) {
  const resolved = path.resolve(filePath)
  return crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 16)
}

/**
 * sha256 of a buffer, hex.
 *
 * @param {Buffer} buffer
 * @returns {string}
 */
export function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

/**
 * Register (or refresh) one material path.
 *
 * The row keeps any parse outcome that already exists; only the path facts and
 * the free metadata are recomputed, so re-registering cannot erase a parse.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} filePath
 * @param {{ now?: string, format?: string }} [options]
 * @returns {object} The stored row.
 */
export function registerMaterial(db, filePath, options = {}) {
  const resolved = path.resolve(filePath)
  const stat = fs.statSync(resolved)
  if (!stat.isFile()) throw new Error(`not a file: ${resolved}`)
  const now = options.now ?? new Date().toISOString()
  const existing = materialAtPath(db, resolved)
  const candidateId = materialId(resolved)
  const id = existing?.id ?? (getMaterial(db, candidateId) === undefined
    ? candidateId : crypto.randomBytes(8).toString('hex'))
  const metadata = inferMetadata(resolved)
  const format = options.format ?? path.extname(resolved).replace(/^\./, '').toLowerCase()

  db.prepare(
    `INSERT INTO materials (id, path, sha256, size, format, title, subject, volume, semester, grade, stage,
                            publisher, edition, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'registered', ?, ?)
     ON CONFLICT (path) DO UPDATE SET
       size = excluded.size,
       format = excluded.format,
       title = excluded.title,
       subject = excluded.subject,
       volume = excluded.volume,
       semester = excluded.semester,
       grade = excluded.grade,
       stage = excluded.stage,
       publisher = excluded.publisher,
       edition = excluded.edition,
       updated_at = excluded.updated_at`,
  ).run(
    id,
    resolved,
    sha256OfFile(resolved),
    stat.size,
    format,
    metadata.title,
    metadata.subject,
    metadata.volume,
    metadata.semester,
    metadata.grade,
    metadata.stage,
    metadata.publisher,
    metadata.edition,
    existing?.created_at ?? now,
    now,
  )
  return materialAtPath(db, resolved)
}

function materialAtPath(db, filePath) {
  return db.prepare('SELECT * FROM materials WHERE path = ?').get(filePath)
}

/**
 * Relink a material only when the new file matches the content its anchors
 * describe. For an occupied path, consolidate the registrations and keep the
 * old id as a reader alias. The original files and existing assets are untouched.
 */
export function relinkMaterial(db, id, filePath, now = new Date().toISOString()) {
  if (!path.isAbsolute(filePath)) return { ok: false, code: 'absolute-path-required', message: '请给资料的新绝对路径。' }
  const resolved = path.resolve(filePath)
  let stat, hash
  try {
    stat = fs.statSync(resolved)
    if (!stat.isFile()) throw new Error('not a file')
    hash = sha256OfFile(resolved)
  } catch {
    return { ok: false, code: 'not-a-file', message: `读不到新位置的资料：${resolved}` }
  }
  const suffix = file => path.extname(file).toLowerCase().replace(/^\.md$/, '.markdown')
  const matches = row => (row.parsed_sha256 ?? row.sha256) === hash && suffix(row.path) === suffix(resolved)

  db.exec('BEGIN IMMEDIATE')
  try {
    const source = getMaterial(db, id)
    let result
    if (source === undefined) {
      result = { ok: false, code: 'unknown-material', message: `没有登记过的资料编号：${id}` }
    } else {
      const target = materialAtPath(db, resolved)
      if (!matches(source) || (target !== undefined && !matches(target))) {
        result = { ok: false, code: 'content-mismatch', message: '新文件与已登记资料的内容或格式不同，无法保留原来的页码和证据。' }
      } else if (source.path === resolved) {
        result = { ok: true, materialId: source.id, path: resolved, merged: source.id !== id }
      } else {
        const canonicalId = target?.id ?? source.id
        if (target === undefined) {
          db.prepare(`UPDATE materials SET path = ?, sha256 = ?, size = ?, updated_at = ?,
            status = CASE WHEN status = 'failed' THEN 'registered' ELSE status END WHERE id = ?`)
            .run(resolved, hash, stat.size, now, source.id)
        } else if (source.order_source === 'user' && target.order_source !== 'user') {
          db.prepare(`UPDATE materials SET order_key = ?, order_label = ?, order_kind = ?, order_source = ?, order_set_at = ?
            WHERE id = ?`).run(source.order_key, source.order_label, source.order_kind, source.order_source, source.order_set_at, canonicalId)
        }
        rebindMaterialReferences(db, source, { id: canonicalId, path: resolved })
        if (target !== undefined) {
          db.prepare('UPDATE material_aliases SET material_id = ? WHERE material_id = ?').run(canonicalId, source.id)
          db.prepare('INSERT INTO material_aliases (id, material_id) VALUES (?, ?)').run(source.id, canonicalId)
          db.prepare('DELETE FROM materials WHERE id = ?').run(source.id)
        }
        result = { ok: true, materialId: canonicalId, path: resolved, merged: target !== undefined }
      }
    }
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * sha256 of a file, read in chunks (a 100 MB textbook should not be buffered
 * twice just to hash it).
 *
 * @param {string} filePath
 * @returns {string}
 */
export function sha256OfFile(filePath) {
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(filePath, 'r')
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    let read = 0
    while ((read = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, read))
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

/**
 * Record the outcome of a parse on the material row.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @param {{ sha256: string, status: 'parsed'|'scanned'|'failed', pageCount: number, avgCharsPerPage: number, now?: string }} summary
 * @returns {void}
 */
export function markMaterialParsed(db, id, summary) {
  const now = summary.now ?? new Date().toISOString()
  db.prepare(
    `UPDATE materials
        SET status = ?, page_count = ?, avg_chars_per_page = ?, parsed_sha256 = ?, parsed_at = ?, updated_at = ?
      WHERE id = ?`,
  ).run(summary.status, summary.pageCount, summary.avgCharsPerPage, summary.sha256, now, now, id)
}

/**
 * Record a failed parse without losing the registration.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @param {{ now?: string }} [options]
 * @returns {void}
 */
export function markMaterialFailed(db, id, options = {}) {
  const now = options.now ?? new Date().toISOString()
  db.prepare('UPDATE materials SET status = ?, updated_at = ? WHERE id = ?').run('failed', now, id)
}

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @returns {object|undefined}
 */
export function getMaterial(db, id) {
  return db.prepare(`SELECT * FROM materials WHERE id = COALESCE(
    (SELECT material_id FROM material_aliases WHERE id = ?), ?)`).get(id, id)
}

/**
 * Every registered material, newest first.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {object[]}
 */
export function listMaterials(db) {
  return db.prepare('SELECT * FROM materials ORDER BY created_at DESC, path ASC').all()
}

/**
 * Remove a registration. The original file is untouched — this only forgets it.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @returns {boolean} Whether a row was removed.
 */
export function forgetMaterial(db, id) {
  const result = db.prepare('DELETE FROM materials WHERE id = ?').run(id)
  return Number(result.changes) > 0
}
