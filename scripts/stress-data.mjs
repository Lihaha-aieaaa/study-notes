#!/usr/bin/env node
/**
 * Stress — data side: HTTP read-path timings, `.md` export, review queue.
 *
 *   # while the Host runs (real routes):
 *   node plugins/study-notes/scripts/stress-data.mjs --url 'http://127.0.0.1:5991/?token=…' \
 *        --data /tmp/sn-stress-1000 --scale 1000 --out /tmp/stress-1000-data.json
 *
 *   # export + review queue need the data directory (Host stopped or not —
 *   # SQLite WAL allows a second connection; the export writes to
 *   # `<data>/export-stress/`, never into the user's library)
 *
 * The HTTP half answers "查询贵不贵"; the export/queue half answers
 * "导出/复习在真实规模下什么读数". Both record bytes and counts, not just ms.
 */
import fs from 'node:fs'
import path from 'node:path'

import { openDatabase } from '../src/db.js'
import { exportNotes } from '../src/export-md.js'
import { ensureLayout, layout } from '../src/paths.js'
import { createReviewQueueTool } from '../src/tools/review-queue.js'
import { createReviewRecordTool } from '../src/tools/review-record.js'

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? fallback : process.argv[index + 1]
}

const URL_ = arg('url', '')
const DATA = path.resolve(arg('data', '/tmp/sn-stress'))
const SCALE = Number(arg('scale', '0'))
const OUT = arg('out', `/tmp/stress-${SCALE}-data.json`)
const NOW = arg('now', '2026-11-08T12:00:00.000Z')
const QUERY = arg('query', '等腰三角形')

const report = { scale: SCALE, dataDir: DATA, now: NOW, http: [], export: null, review: null, errors: [] }

async function timed(label, fn) {
  const t0 = process.hrtime.bigint()
  try {
    const value = await fn()
    const ms = Number(process.hrtime.bigint() - t0) / 1e6
    return { label, ok: true, ms: Math.round(ms * 10) / 10, value }
  } catch (error) {
    const ms = Number(process.hrtime.bigint() - t0) / 1e6
    report.errors.push({ where: label, error: String(error.message ?? error) })
    return { label, ok: false, ms: Math.round(ms * 10) / 10, error: String(error.message ?? error) }
  }
}

async function httpGet(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  const text = await response.text()
  return { status: response.status, bytes: Buffer.byteLength(text), body: text }
}

async function httpHalf() {
  if (URL_ === '') return
  const base = URL_.replace(/\/\?.*$/, '')
  const token = URL_.includes('?') ? URL_.slice(URL_.indexOf('?') + 1) : ''
  const withToken = (pathname) => `${base}${pathname}${token === '' ? '' : `${pathname.includes('?') ? '&' : '?'}${token}`}`
  const cases = [
    { label: 'graph-default', path: '/study-notes/graph' },
    { label: 'graph-groupBy-material', path: '/study-notes/graph?groupBy=material' },
    { label: 'graph-groupBy-chapter', path: '/study-notes/graph?groupBy=chapter' },
    { label: 'graph-groupBy-order', path: '/study-notes/graph?groupBy=order' },
    { label: 'graph-search', path: `/study-notes/graph?query=${encodeURIComponent(QUERY)}` },
    { label: 'note-list-limit100', path: '/study-notes/note?limit=100' },
    { label: 'note-list-limit1000', path: '/study-notes/note?limit=1000' },
    { label: 'note-list-limit5000', path: '/study-notes/note?limit=5000' },
    { label: 'note-list-search', path: `/study-notes/note?limit=100&query=${encodeURIComponent(QUERY)}` },
  ]
  for (const entry of cases) {
    const reading = await timed(entry.label, async () => {
      const first = await httpGet(withToken(entry.path))
      if (first.status !== 200) throw new Error(`HTTP ${first.status}: ${first.body.slice(0, 120)}`)
      let parsed = null
      try {
        parsed = JSON.parse(first.body)
      } catch {
        parsed = null
      }
      const counts = parsed === null
        ? {}
        : {
            notes: Array.isArray(parsed.notes) ? parsed.notes.length : undefined,
            nodes: Array.isArray(parsed.nodes) ? parsed.nodes.length : undefined,
            regions: Array.isArray(parsed.regions) ? parsed.regions.length : undefined,
            total: parsed.total ?? parsed.counts?.total ?? undefined,
          }
      return { status: first.status, bytes: first.bytes, ...counts }
    })
    report.http.push(reading)
  }
}

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

async function exportHalf() {
  const paths = ensureLayout(layout(DATA))
  const db = openDatabase(paths.databaseFile)
  try {
    const outDir = path.join(DATA, 'export-stress')
    fs.rmSync(outDir, { recursive: true, force: true })
    const run = await timed('export-md', async () => exportNotes(db, { outDir, now: NOW }))
    if (run.ok) {
      const files = walk(outDir)
      const bytes = files.reduce((sum, file) => sum + fs.statSync(file).size, 0)
      report.export = {
        ok: true,
        ms: run.ms,
        outDir,
        files: files.length,
        bytes,
        noteFiles: run.value.noteFiles ?? null,
        questionFiles: run.value.files ?? null,
        written: run.value.written ?? null,
        clickableLinks: run.value.clickableLinks ?? null,
        pendingLinks: run.value.pendingLinks ?? null,
        largest: files
          .map((file) => ({ file: path.relative(outDir, file), bytes: fs.statSync(file).size }))
          .sort((a, b) => b.bytes - a.bytes)
          .slice(0, 3),
      }
      // 再跑一次：幂等性（内容相同不重写）——第二遍应更快且文件数不变。
      const again = await timed('export-md-again', async () => exportNotes(db, { outDir, now: NOW }))
      report.export.againMs = again.ms
      report.export.againFiles = walk(outDir).length
    } else {
      report.export = { ok: false, ms: run.ms, error: run.error }
    }
  } finally {
    db.close()
  }
}

async function reviewHalf() {
  const paths = ensureLayout(layout(DATA))
  const db = openDatabase(paths.databaseFile)
  try {
    const queue = createReviewQueueTool({ db, now: () => NOW })
    const record = createReviewRecordTool({ db, now: () => NOW })

    const first = await timed('review-queue-cap60', async () => queue.execute({ limit: 60 }))
    const summary = (value) => ({
      dueCount: value.dueCount,
      returnedCount: value.returnedCount,
      limit: value.limit,
      remaining: value.remaining,
      reason: value.reason,
      consecutiveLapses: value.consecutiveLapses,
      carryOver: value.carryOver,
    })

    const state = { first: first.ok ? { ms: first.ms, ...summary(first.value) } : { ok: false, error: first.error } }

    if (first.ok) {
      // 模拟确认5张评分，再查即时队列：尚未到期的应暂时离队。
      const graded = first.value.notes.slice(0, 5)
      for (const note of graded) {
        await timed(`review-record-${note.noteId}`, async () => record.execute({ noteId: note.noteId, grade: 3, confirmed: true }))
      }
      const second = await timed('review-queue-after-5', async () => queue.execute({ limit: 60 }))
      state.afterFiveRecords = second.ok
        ? {
            ms: second.ms,
            ...summary(second.value),
            gradedReappeared: graded.filter((note) => second.value.notes.some((row) => row.noteId === note.noteId)).length,
          }
        : { ok: false, error: second.error }

      // 再模拟两次确认的“忘了”：记录事实，不自动降低本次 limit。
      const victim = (second.ok ? second.value.notes[0] : first.value.notes[0])
      if (victim !== undefined) {
        await timed('review-record-lapse-1', async () => record.execute({ noteId: victim.noteId, grade: 1, confirmed: true }))
        await timed('review-record-lapse-2', async () => record.execute({ noteId: victim.noteId, grade: 1, confirmed: true }))
        const third = await timed('review-queue-after-lapses', async () => queue.execute({ limit: 60 }))
        state.afterTwoLapses = third.ok ? { ms: third.ms, ...summary(third.value) } : { ok: false, error: third.error }
      }
    }
    report.review = state
  } finally {
    db.close()
  }
}

async function main() {
  await httpHalf()
  await exportHalf()
  await reviewHalf()
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ scale: SCALE, http: report.http.length, export: report.export?.ms, review: report.review?.first?.ms, errors: report.errors.length, out: OUT }))
  if (report.errors.length > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
