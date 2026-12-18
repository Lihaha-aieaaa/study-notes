#!/usr/bin/env node
/**
 * Stress fixture generator — deterministic, offline, no model calls.
 *
 *   node plugins/study-notes/scripts/stress-seed.mjs \
 *        --data /tmp/sn-stress-2000 --notes 2000 --seed 20261108 \
 *        [--materials a.pdf,b.pdf,c.pdf]
 *
 * The same `--seed` + `--notes` + material list produces byte-identical note
 * rows (ids, timestamps, pages, tags, origins, review state), so every reading
 * in `evidence-stress/` can be reproduced. It writes only into `--data`.
 *
 * Notes are spread across the real textbooks given by `--materials`
 * (round-robin), with:
 *   - a printable page inside that book's page count (needs a real parse),
 *   - 1–3 tags from a fixed pool (plus the book's subject),
 *   - `created_at` spread over the past 120 days (so「周」分组/排序有东西可排),
 *   - a review_state row for most of them, with `due` in the past for ~60 %
 *     (the review queue needs real due rows at 1000).
 */
import fs from 'node:fs'
import path from 'node:path'

import { openDatabase } from '../src/db.js'
import { ingestMaterial } from '../src/ingest/index.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { createNote } from '../src/notes.js'
import { ensureLayout, layout } from '../src/paths.js'

/* ── args ─────────────────────────────────────────────────────────────── */

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? fallback : process.argv[index + 1]
}

const DATA = path.resolve(arg('data', '/tmp/sn-stress'))
const NOTES = Number(arg('notes', '200'))
const SEED = Number(arg('seed', '20261108'))
const MATERIALS = (arg('materials', '') || '')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean)

if (!Number.isFinite(NOTES) || NOTES <= 0) {
  console.error('--notes 需要一个正整数')
  process.exit(2)
}

/* ── deterministic PRNG (mulberry32) ──────────────────────────────────── */

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rnd = mulberry32(SEED)
const pick = (list) => list[Math.floor(rnd() * list.length) % list.length]
const int = (min, max) => min + Math.floor(rnd() * (max - min + 1))

/* ── fixed vocabulary (no Date.now, no locale, no randomness beyond rnd) ── */

const TOPICS = [
  '勾股定理', '平行四边形的判定', '一次函数图象', '二次根式的化简', '因式分解',
  '三角形全等', '相似三角形', '圆的性质', '概率初步', '数据的波动',
  '法拉第电磁感应', '动量守恒', '热力学第一定律', '光的折射', '简谐运动',
  '氧化还原反应', '细胞呼吸', '基因的分离', '生态系统的能量流动', '元素周期律',
]
const TAG_POOL = [
  '勾股定理', '几何', '代数', '函数', '统计', '概率',
  '电磁学', '力学', '热学', '光学', '化学', '生物',
  '重点', '易错', '课堂笔记', '习题课', '章节小结',
]
const ORIGINS = ['model', 'model', 'model', 'model', 'model', 'user', 'pipeline']

const BASE = Date.UTC(2026, 10, 8, 12, 0, 0) // 2026-11-08T12:00:00Z — fixed, not “now”
const DAY = 86400000

/* ── data dir ────────────────────────────────────────────────────────── */

fs.rmSync(DATA, { recursive: true, force: true })
const paths = ensureLayout(layout(DATA))
const db = openDatabase(paths.databaseFile)

/* ── materials (real textbooks; parse so chapter view has an outline) ──── */

const materials = []
for (const file of MATERIALS) {
  if (!fs.existsSync(file)) {
    console.error(`找不到教材：${file}`)
    process.exit(3)
  }
  const row = registerMaterial(db, file, { now: new Date(BASE).toISOString() })
  const parsed = ingestMaterial({ filePath: file, paths: { assetsDir: paths.assetsDir, cacheDir: paths.cacheDir } })
  const pageCount = Math.max(1, Number(parsed.pageCount) || 1)
  db.prepare(
    'UPDATE materials SET status = ?, page_count = ?, avg_chars_per_page = ?, parsed_at = ?, parsed_sha256 = ? WHERE id = ?',
  ).run(parsed.status === 'scanned' ? 'scanned' : 'parsed', pageCount, parsed.avgCharsPerPage, new Date(BASE).toISOString(), parsed.sha256, row.id)
  materials.push({ id: row.id, title: row.title ?? path.basename(file), pageCount })
  process.stderr.write(`材料：${row.title ?? file}（${pageCount} 页）\n`)
}

if (materials.length === 0) materials.push({ id: null, title: '无资料', pageCount: 200 })

/* ── notes ───────────────────────────────────────────────────────────── */

const bodies = []
for (let i = 0; i < NOTES; i += 1) {
  const material = materials[i % materials.length]
  const topic = pick(TOPICS)
  const tagCount = int(1, 3)
  const tags = new Set([topic])
  while (tags.size < tagCount) tags.add(pick(TAG_POOL))
  const createdMs = BASE - int(0, 120) * DAY - int(0, 23) * 3600000 - int(0, 59) * 60000
  const createdAt = new Date(createdMs).toISOString()
  const id = `n-stress-${String(i).padStart(5, '0')}-${SEED}`
  const page = int(1, material.pageCount)
  const paragraph = int(1, 8)
  const body = [
    `【${topic}】第 ${i + 1} 张压测笔记。`,
    `这一段用于压测检索与列表渲染，内容由固定种子 ${SEED} 生成，不含真实学生数据。`,
    `要点：${topic} 的第 ${paragraph} 条性质；页码 P.${page}；标签 ${[...tags].join(' / ')}。`,
    `文中刻意放入可检索词：等腰三角形、勾股数、类比推理、斜率、电阻。`,
  ].join('\n')

  createNote(db, {
    id,
    title: `${topic} · 压测样本 ${String(i + 1).padStart(4, '0')}`,
    body,
    tags: [...tags],
    origin: pick(ORIGINS),
    source: {
      materialId: material.id,
      path: null,
      page,
      pageEnd: page,
      paraStart: paragraph,
      paraEnd: paragraph,
    },
    push: true,
    now: createdAt,
  })
  bodies.push({ id, due: rnd() < 0.6, reviews: int(0, 6), lapses: int(0, 3) })
}

/* ── review state: a real due distribution for the queue ──────────────── */

const updateReview = db.prepare(
  `UPDATE review_state
      SET stability = ?, difficulty = ?, due = ?, reviews = ?, lapses = ?, last_grade = ?
    WHERE note_id = ?`,
)
for (const entry of bodies) {
  const stability = Number((rnd() * 30 + 0.4).toFixed(4))
  const difficulty = Number((rnd() * 9 + 1).toFixed(4))
  // Due rows are spread across the last 5 days (so “当日上限/结转” press on it);
  // future rows are spread across the next 60 days.
  const dueMs = entry.due
    ? BASE - int(0, 5) * DAY - int(0, 86400) * 1000
    : BASE + int(1, 60) * DAY
  updateReview.run(
    stability,
    difficulty,
    new Date(dueMs).toISOString(),
    entry.reviews,
    entry.lapses,
    entry.reviews > 0 ? int(1, 4) : null,
    entry.id,
  )
}

const counts = {
  notes: db.prepare('SELECT COUNT(*) AS n FROM notes').get().n,
  due: db.prepare("SELECT COUNT(*) AS n FROM review_state WHERE due <= ?").get(new Date(BASE).toISOString()).n,
  materials: db.prepare('SELECT COUNT(*) AS n FROM materials').get().n,
  tags: (() => { try { return db.prepare('SELECT COUNT(DISTINCT tag) AS n FROM tags').get().n } catch { return null } })(),
}
db.close()

console.log(JSON.stringify({ dataDir: DATA, seed: SEED, ...counts, materialRows: materials }, null, 2))
