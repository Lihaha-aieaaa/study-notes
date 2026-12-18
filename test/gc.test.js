/**
 * t59：文件管理收口。
 *
 * 三条用户决定（2026-11-08）：
 * 1. 删掉 `notes/` 死目录（正文只在库里），老库里的空目录下次启动安全移除；
 * 2. 资源回收：启动清一次 + 删除后清一次 + **最后一次写入后闲置 30 分钟**清一次；
 *    只删 `assets/` 与 `cache/` 里无引用的文件，5 分钟内动过的不碰，每次给一行读数；
 * 3. 导出落到 `export/<时间戳>/`；备份不做功能，README 写清「整目录复制即备份」。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import {
  IDLE_GC_MS,
  MIN_AGE_MS,
  collectGarbage,
  createIdleCollector,
  exportDirName,
} from '../src/gc.js'
import { ensureLayout, layout, removeLegacyNotesDir } from '../src/paths.js'

const NOW = '2026-11-08T09:00:00.000Z'
const ANCIENT = new Date(Date.now() - 60 * 60 * 1000)

/**
 * A temp data dir with the layout + a database.
 *
 * @param {(ctx: { db: any, paths: any, dir: string, log: string[] }) => void} body
 */
async function withDataDir(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-gc-'))
  const paths = ensureLayout(layout(dir))
  const db = openDatabase(paths.databaseFile)
  const log = []
  try {
    db.prepare(`INSERT INTO materials (id, path, sha256, size, format, title, status, page_count, created_at, updated_at)
      VALUES ('m1', '/tmp/m1.pdf', 'sha', 1, 'pdf', '数学八年级下册', 'parsed', 126, ?, ?)`).run(NOW, NOW)
    return await body({ db, paths, dir, log: log })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Write a file and make it look old, so GC may touch it. */
function oldFile(file, content = 'x') {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  fs.utimesSync(file, ANCIENT, ANCIENT)
}

test('the notes/ directory is gone: not created, and an empty leftover is removed on startup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-layout-'))
  try {
    // 老库：上一次版本建过空的 notes/
    fs.mkdirSync(path.join(dir, 'notes'))
    const paths = ensureLayout(layout(dir))
    assert.equal('notesDir' in paths, false, 'layout 不再产出 notesDir')
    assert.equal(fs.existsSync(path.join(dir, 'notes')), false, '空目录被安全移除')
    // 这个用例只建目录，不建库——所以这里只有三个目录，没有 study-notes.db。
    assert.deepEqual(fs.readdirSync(dir).sort(), ['assets', 'cache', 'export'])

    // 非空：不删，只报一行。
    fs.mkdirSync(path.join(dir, 'notes'))
    fs.writeFileSync(path.join(dir, 'notes', 'manual.md'), '# 有人手动放的')
    const log = []
    const outcome = removeLegacyNotesDir(layout(dir), (line) => log.push(line))
    assert.equal(outcome, 'kept')
    assert.equal(fs.existsSync(path.join(dir, 'notes', 'manual.md')), true, '非空目录不许删')
    assert.equal(log.length, 1)
    assert.match(log[0], /非空.*保留不删/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('garbage collection removes unreferenced assets and cache files, keeps referenced ones', async () => {
  await withDataDir(({ db, paths, log }) => {
    insertNote(db, {
      id: 'n1', title: '勾股定理', now: NOW,
      images: ['m1/fig-001.png'],
    })
    // 有引用的图（note.images 里写着）→ 留
    oldFile(path.join(paths.assetsDir, 'm1', 'fig-001.png'))
    // 同一份资料的另一张图：资料还在库里 → 也留（它属于这本书的整套图）
    oldFile(path.join(paths.assetsDir, 'm1', 'fig-002.png'))
    // 资料没了、也没人引用 → 删
    oldFile(path.join(paths.assetsDir, 'gone-material', 'fig-009.png'))
    // 缓存：有资料的留，没资料的删
    oldFile(path.join(paths.cacheDir, 'm1.json'), '{}')
    oldFile(path.join(paths.cacheDir, 'gone-material.json'), '{}')

    const report = collectGarbage(db, paths, { log: (line) => log.push(line) })
    assert.equal(fs.existsSync(path.join(paths.assetsDir, 'm1', 'fig-001.png')), true, '被 note 引用的图要留')
    assert.equal(fs.existsSync(path.join(paths.assetsDir, 'm1', 'fig-002.png')), true, '资料还在，整套图都留')
    assert.equal(fs.existsSync(path.join(paths.assetsDir, 'gone-material', 'fig-009.png')), false, '无引用要删')
    assert.equal(fs.existsSync(path.join(paths.cacheDir, 'm1.json')), true, '资料还在，缓存要留')
    assert.equal(fs.existsSync(path.join(paths.cacheDir, 'gone-material.json')), false, '孤儿缓存要删')
    assert.equal(report.deletedAssets, 1)
    assert.equal(report.deletedCache, 1)
    assert.ok(report.bytes > 0)
    // 一行读数，含扫描/删除/字节/耗时。
    assert.equal(log.length, 1)
    assert.match(log[0], /扫描 assets \d+ \/ cache \d+/)
    assert.match(log[0], /删除 2 个文件/)
    assert.match(log[0], /耗时 \d+ms/)
  })
})

test('files touched in the last five minutes are never deleted, and an empty run still reports', async () => {
  await withDataDir(({ db, paths, log }) => {
    // 刚写的孤儿文件：现在不能删。
    fs.mkdirSync(path.join(paths.assetsDir, 'gone-material'), { recursive: true })
    fs.writeFileSync(path.join(paths.assetsDir, 'gone-material', 'fig-new.png'), 'fresh')
    fs.writeFileSync(path.join(paths.cacheDir, 'gone.json'), '{}')

    const report = collectGarbage(db, paths, { log: (line) => log.push(line) })
    assert.equal(fs.existsSync(path.join(paths.assetsDir, 'gone-material', 'fig-new.png')), true, '5 分钟内的文件不许删')
    assert.equal(fs.existsSync(path.join(paths.cacheDir, 'gone.json')), true)
    assert.equal(report.deletedAssets, 0)
    assert.equal(report.deletedCache, 0)
    assert.ok(report.keptRecent >= 2)
    assert.equal(report.bytes, 0)
    // 空跑也有读数。
    assert.equal(log.length, 1)
    assert.match(log[0], /删除 0 个文件（0 字节）/)
    assert.equal(MIN_AGE_MS, 5 * 60 * 1000)
  })
})

test('the idle collector re-arms one timer, never stacks, and is 30 minutes', () => {
  assert.equal(IDLE_GC_MS, 30 * 60 * 1000, '闲置窗口是 30 分钟')
  let nextId = 1
  const live = new Map()
  let runs = 0
  const collector = createIdleCollector({
    idleMs: IDLE_GC_MS,
    collect: () => {
      runs += 1
      return { ok: true }
    },
    setTimer: (fn, ms) => {
      const id = nextId++
      live.set(id, { fn, ms })
      return id
    },
    clearTimer: (handle) => live.delete(handle),
  })

  collector.touch()
  collector.touch()
  collector.touch()
  // 三次写入 → 排过三次，但同时活着的只有一个（每次都把上一个取消）。
  assert.equal(collector.scheduled(), 3)
  assert.equal(live.size, 1, '只会有一个待触发的定时器')
  assert.equal([...live.values()][0].ms, IDLE_GC_MS)
  assert.equal(runs, 0, '没到点不许清')

  // 到点：清一次。
  const [pending] = [...live.values()]
  live.clear()
  pending.fn()
  assert.equal(runs, 1)
  assert.equal(collector.pending(), false)

  // 立刻清（删除后 / 启动时）：会取消挂起的定时器。
  collector.touch()
  collector.runNow()
  assert.equal(runs, 2)
  assert.equal(collector.pending(), false, 'runNow 之后不该还挂着定时器')
  collector.stop()
  assert.equal(collector.pending(), false)
})

test('the idle collector survives a failing collection', () => {
  const logs = []
  let timer = null
  const collector = createIdleCollector({
    idleMs: 10,
    collect: () => {
      throw new Error('磁盘忙')
    },
    setTimer: (fn) => {
      timer = fn
      return 1
    },
    clearTimer: () => {
      timer = null
    },
    log: (line) => logs.push(line),
  })
  collector.touch()
  assert.doesNotThrow(() => timer())
  assert.equal(logs.length, 1)
  assert.match(logs[0], /资源回收失败/)
})

test('exports go into export/<timestamp>/ so runs stop mixing', async () => {
  await withDataDir(async ({ db, paths, dir }) => {
    insertNote(db, { id: 'n1', title: '勾股定理', now: NOW })
    const { exportNotes } = await import('../src/export-md.js')
    const first = exportNotes(db, { outDir: paths.exportDir, now: '2026-11-08T10:00:00.000Z' })
    const second = exportNotes(db, { outDir: paths.exportDir, now: '2026-11-08T11:30:00.000Z' })
    assert.equal(exportDirName('2026-11-08T10:00:00.000Z'), 'export-20261108100000')
    assert.equal(path.basename(first.outDir), 'export-20261108100000')
    assert.equal(path.basename(second.outDir), 'export-20261108113000')
    assert.notEqual(first.outDir, second.outDir)
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name === 'export').length, 1)
    assert.equal(fs.readdirSync(paths.exportDir).length, 2, '两次导出两个目录，互不覆盖')
    assert.ok(fs.existsSync(path.join(first.outDir, '勾股定理.md')))
  })
})
