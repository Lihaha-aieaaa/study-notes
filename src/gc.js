/**
 * 资源回收：删掉 `assets/` 与 `cache/` 里**没有任何引用**的文件（t59）。
 *
 * 用户的规则（2026-11-08）：
 * - 最后一次写入后闲置 **30 分钟**自动清一次；插件启动时也清一次；
 * - **不引入常驻服务**：只有一个 `setTimeout`，每次写入重排（debounce），
 *   进程退出即失效——没有守护线程、没有 setInterval、没有文件监听；
 * - 安全第一：mtime 在 **5 分钟**以内的文件一律不动（可能正在写）；
 * - 每次清理都给一行读数（扫描 / 删除 / 字节 / 耗时），**空跑也报**。
 *
 * ## 什么算「有引用」
 *
 * | 文件 | 引用来源 |
 * |---|---|
 * | `assets/<materialId>/fig-xxx.png` | ① 还有 note 的 `images` 里写着这个引用；② 这份资料还在库里（它的整套图还在用） |
 * | `cache/<materialId>.json` | 资料编号仍在登记表或别名表中（缓存按 sha256 自行失效） |
 *
 * 所以「材料忘了登记、note 也删了」以后留下的图与缓存才会被清掉，别的一概不动。
 *
 * @module study-notes/gc
 */
import fs from 'node:fs'
import path from 'node:path'

/** 闲置多久之后清一次：用户定的 30 分钟。 */
export const IDLE_GC_MS = 30 * 60 * 1000

/** mtime 比这更新的文件不删（可能正在写）。 */
export const MIN_AGE_MS = 5 * 60 * 1000

/** 导出子目录：`export/<时间戳>/`，多次导出不混在同一层。 */
export const EXPORT_STAMP_FORMAT = 'export-'

/**
 * 「这个时间点导出的目录叫什么」——同一毫秒内两次导出会得到同一个名字，这是
 * 有意的：内容一样、幂等，就不该多出一个目录。
 *
 * @param {string} iso
 * @returns {string}
 */
export function exportDirName(iso) {
  const stamp = String(iso ?? '').replace(/[^0-9]/g, '').slice(0, 14)
  return `${EXPORT_STAMP_FORMAT}${stamp === '' ? 'unknown' : stamp}`
}

/**
 * 列出目录里的普通文件（不递归子目录的内容，但会返回子目录名以便调用方决定）。
 *
 * @param {string} dir
 * @returns {{ name: string, file: string, isDir: boolean }[]}
 */
function listEntries(dir) {
  let names
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names.map((name) => {
    const file = path.join(dir, name)
    let isDir = false
    try {
      isDir = fs.statSync(file).isDirectory()
    } catch {
      isDir = false
    }
    return { name, file, isDir }
  })
}

/**
 * 哪些图还被引用着。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ refs: Set<string>, materials: Set<string> }}
 */
export function assetReferences(db) {
  const refs = new Set()
  for (const row of db.prepare('SELECT images FROM notes').all()) {
    let images = []
    try {
      images = JSON.parse(row.images ?? '[]')
    } catch {
      images = []
    }
    for (const ref of Array.isArray(images) ? images : []) {
      if (typeof ref === 'string' && ref !== '') refs.add(ref)
    }
  }
  const materials = new Set(db.prepare('SELECT id FROM materials UNION ALL SELECT id FROM material_aliases').all().map((row) => row.id))
  return { refs, materials }
}

/**
 * 清一次。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof import('./paths.js').layout>} paths
 * @param {{ now?: number, minAgeMs?: number, log?: (line: string) => void, dryRun?: boolean }} [options]
 * @returns {{
 *   scannedAssets: number, deletedAssets: number,
 *   scannedCache: number, deletedCache: number,
 *   bytes: number, keptRecent: number, skipped: string[],
 *   ms: number, note: string,
 * }}
 */
export function collectGarbage(db, paths, options = {}) {
  const started = Date.now()
  const now = Number.isFinite(options.now) ? options.now : started
  const minAgeMs = Number.isFinite(options.minAgeMs) ? options.minAgeMs : MIN_AGE_MS
  const log = typeof options.log === 'function' ? options.log : () => {}
  const dryRun = options.dryRun === true
  const { refs, materials } = assetReferences(db)

  let scannedAssets = 0
  let deletedAssets = 0
  let scannedCache = 0
  let deletedCache = 0
  let bytes = 0
  let keptRecent = 0
  const skipped = []

  const removable = (file) => {
    let stat
    try {
      stat = fs.statSync(file)
    } catch {
      return null
    }
    if (now - stat.mtimeMs < minAgeMs) {
      keptRecent += 1
      return null
    }
    return stat
  }

  // ── assets/<materialId>/<fig> ───────────────────────────────────────────
  for (const entry of listEntries(paths.assetsDir)) {
    if (!entry.isDir) {
      // 资产根目录下的散落文件：没有 materialId 目录就说明不是这里产出的。
      scannedAssets += 1
      const stat = removable(entry.file)
      if (stat === null) continue
      if (dryRun) continue
      fs.rmSync(entry.file, { force: true })
      deletedAssets += 1
      bytes += stat.size
      continue
    }
    const materialId = entry.name
    for (const figure of listEntries(entry.file)) {
      if (figure.isDir) continue
      scannedAssets += 1
      const ref = `${materialId}/${figure.name}`
      const referenced = refs.has(ref) || materials.has(materialId)
      if (referenced) continue
      const stat = removable(figure.file)
      if (stat === null) continue
      if (!dryRun) fs.rmSync(figure.file, { force: true })
      deletedAssets += 1
      bytes += stat.size
    }
    // 整个资料都没了、图也清空了：把这个空目录一起收掉。
    if (!materials.has(materialId) && listEntries(entry.file).length === 0 && !dryRun) {
      try {
        fs.rmdirSync(entry.file)
      } catch {
        skipped.push(`${materialId}/（目录非空，保留）`)
      }
    }
  }

  // ── cache/<materialId>.json ────────────────────────────────────────────
  for (const entry of listEntries(paths.cacheDir)) {
    if (entry.isDir) continue
    scannedCache += 1
    const materialId = entry.name.replace(/\.json$/i, '')
    if (materials.has(materialId)) continue
    const stat = removable(entry.file)
    if (stat === null) continue
    if (!dryRun) fs.rmSync(entry.file, { force: true })
    deletedCache += 1
    bytes += stat.size
  }

  const ms = Date.now() - started
  const note = `资源回收：扫描 assets ${scannedAssets} / cache ${scannedCache}，`
    + `删除 ${deletedAssets + deletedCache} 个文件（${bytes} 字节），`
    + `保留近期 ${keptRecent} 个（< ${Math.round(minAgeMs / 60000)} 分钟），耗时 ${ms}ms`
    + `${dryRun ? '（试运行，未删）' : ''}`
  log(note)
  return {
    scannedAssets,
    deletedAssets,
    scannedCache,
    deletedCache,
    bytes,
    keptRecent,
    skipped,
    ms,
    note,
  }
}

/**
 * 一个可重排的闲置清理器：**只有一个** `setTimeout`，每次写入把它推后。
 *
 * 没有 setInterval、没有后台服务、没有文件监听——进程退出，定时器就没了。
 *
 * @param {{
 *   collect: () => any,
 *   idleMs?: number,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 *   log?: (line: string) => void,
 * }} options
 * @returns {{ touch: () => void, runNow: () => any, stop: () => void, pending: () => boolean, scheduled: () => number, idleMs: number }}
 */
export function createIdleCollector(options) {
  const idleMs = Number.isFinite(options.idleMs) ? options.idleMs : IDLE_GC_MS
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle))
  const log = typeof options.log === 'function' ? options.log : () => {}
  let handle = null
  /** 一共排过多少次定时器（测试用它证明"重排不堆叠"）。 */
  let scheduled = 0

  const cancel = () => {
    if (handle !== null) {
      clearTimer(handle)
      handle = null
    }
  }

  return {
    idleMs,
    /** 每次写入后调用：把清理推后到「最后一次写入 + idleMs」。 */
    touch() {
      cancel()
      scheduled += 1
      handle = setTimer(() => {
        handle = null
        try {
          options.collect()
        } catch (error) {
          log(`资源回收失败（忽略，不影响写入）：${error?.message ?? error}`)
        }
      }, idleMs)
      // 在 Node 里别让这个定时器把进程吊住。
      if (typeof handle?.unref === 'function') handle.unref()
    },
    /** 立刻清一次（启动时 / 删除后）。 */
    runNow() {
      cancel()
      return options.collect()
    },
    stop: cancel,
    pending: () => handle !== null,
    scheduled: () => scheduled,
  }
}
