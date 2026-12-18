/**
 * Cross-platform path resolution for the study-notes plugin.
 *
 * All paths are plain filesystem paths built with `node:path`, never string
 * concatenation, so Windows (`\`) and macOS/Linux (`/`) resolve identically.
 * There is no `file://` conversion anywhere: the browser never receives a
 * filesystem path (see `src/assets.js`).
 *
 * @module study-notes/paths
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Subdirectory of `$DSH_HOME` that holds every study-notes artifact. */
export const DATA_DIR_NAME = 'study-notes'

/** File name of the SQLite database inside the data directory. */
export const DB_FILE_NAME = 'study-notes.db'

/** Subdirectory of the data directory that holds extracted, servable images. */
export const ASSETS_DIR_NAME = 'assets'

/**
 * Resolve the plugin's data directory.
 *
 * Precedence:
 *  1. `config.dataDir` (absolute, or relative to the Host process cwd);
 *  2. `$DSH_HOME/study-notes` — `DSH_HOME` is exported into every shell this
 *     Harness launches (`~/.dsh` on the reference machine);
 *  3. `~/.dsh/study-notes` when `DSH_HOME` is unset (a Host booted without a
 *     profile).
 *
 * @param {{ dataDir?: string } | undefined} config Row config.
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env]
 * @param {() => string} [homedir]
 * @returns {string} Absolute data directory (not created).
 */
export function resolveDataDir(config, env = process.env, homedir = os.homedir) {
  const configured = config?.dataDir
  if (typeof configured === 'string' && configured.trim() !== '') {
    return path.resolve(configured)
  }
  const home = env?.DSH_HOME && env.DSH_HOME.trim() !== '' ? env.DSH_HOME : path.join(homedir(), '.dsh')
  return path.resolve(home, DATA_DIR_NAME)
}

/**
 * Create a directory (and its parents) when missing.
 *
 * @param {string} dir Absolute directory path.
 * @returns {string} The same path, for chaining.
 */
export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/**
 * Every path this plugin writes, derived from one data directory.
 *
 * @param {string} dataDir Absolute data directory.
 * @returns {{ dataDir: string, databaseFile: string, assetsDir: string, cacheDir: string, exportDir: string }}
 */
export function layout(dataDir) {
  const root = path.resolve(dataDir)
  return {
    dataDir: root,
    databaseFile: path.join(root, DB_FILE_NAME),
    assetsDir: path.join(root, ASSETS_DIR_NAME),
    // Parsed-text cache and export packages — design doc §5.
    // 注意：**没有 `notes/`**。t59 之前这里有一个永远空着的 notes 目录（设计稿里
    // 提过「note 正文存 md」，实际正文只在库里），留着只会让人以为正文有两份。
    cacheDir: path.join(root, 'cache'),
    exportDir: path.join(root, 'export'),
  }
}

/**
 * Create every directory `layout()` names.
 *
 * @param {ReturnType<typeof layout>} paths
 * @returns {ReturnType<typeof layout>}
 */
export function ensureLayout(paths) {
  for (const dir of [paths.dataDir, paths.assetsDir, paths.cacheDir, paths.exportDir]) {
    ensureDir(dir)
  }
  removeLegacyNotesDir(paths)
  return paths
}

/** 旧版本留下的 `notes/` 目录名（t59 起不再创建）。 */
export const LEGACY_NOTES_DIR = 'notes'

/**
 * 安全移除历史遗留的 `notes/` 目录。
 *
 * 只在**确实存在且为空**时删；非空说明有人手动往里面放过东西，那就别动，
 * 只报一行说明（用户 2026-11-08 的要求：「万一有人手动放过东西」）。
 *
 * @param {ReturnType<typeof layout>} paths
 * @param {(line: string) => void} [log]
 * @returns {'absent'|'removed'|'kept'}
 */
export function removeLegacyNotesDir(paths, log = () => {}) {
  const legacy = path.join(paths.dataDir, LEGACY_NOTES_DIR)
  let names
  try {
    names = fs.readdirSync(legacy)
  } catch {
    return 'absent'
  }
  if (names.length > 0) {
    log(`旧的 ${LEGACY_NOTES_DIR}/ 目录非空（${names.length} 项），保留不删`)
    return 'kept'
  }
  try {
    fs.rmdirSync(legacy)
    log(`已移除空的旧 ${LEGACY_NOTES_DIR}/ 目录（正文只在库里，这个目录不再使用）`)
    return 'removed'
  } catch {
    return 'absent'
  }
}
