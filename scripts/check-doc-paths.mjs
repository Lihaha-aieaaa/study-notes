#!/usr/bin/env node
/**
 * Guard: every path a document mentions must exist.
 *
 * ## Why this is a script and a test (t39, user rule 2026-11-08)
 *
 * t37 audited the README once by hand and found three references to a file that
 * had moved (`src/tools/figure-warning.js`). The user's rule: that class of
 * problem — **a document pointing at a file that is not there** — must be checked
 * continuously, not rediscovered by accident. So the audit lives here, and
 * `test/doc-paths.test.js` runs it inside `node --test`.
 *
 * Scan README.md and Markdown under the public docs/ and skills/ directories.
 * COUPLING.md is covered separately by test/coupling.test.js.
 *
 * ## What is extracted
 *
 * 1. **Backticked tokens** (`` `src/foo.js` ``) that look like repository paths:
 *    they start with a known root (`src/ scripts/ test/ web/ evidence/ docs/ skills/`) or
 *    are one of the plugin's root files.
 * 2. Directory trees rooted at a known path, including nested filenames.
 * 3. Local scripts and tests in runnable Node commands.
 *
 * A `:12` / `:12-18` suffix is a line reference, so it is stripped before the
 * existence check (`src/figures.js:68` → `src/figures.js`).
 *
 * ## Whitelist rules (explicit, each with a reason)
 *
 * Every entry must still be doing work, otherwise it is reported as a violation:
 * a glob entry must still match at least one real file, a pattern entry must still
 * match at least one documented reference. If the reason disappears, the entry
 * must be deleted — otherwise the whitelist quietly hides future problems.
 *
 * @module study-notes/scripts/check-doc-paths
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const PLUGIN_ROOT = path.resolve(HERE, '..')

/** Roots whose paths belong to the repository (and are worth checking). */
const KNOWN_ROOTS = ['src/', 'scripts/', 'test/', 'web/', 'evidence/', 'docs/', 'skills/', 'locale/', 'test-support/']

/** Root files that are legitimately referenced by name. */
const ROOT_FILES = new Set(['index.js', 'client.js', 'package.json', 'README.md', 'COUPLING.md', 'cordis.patch.yml', 'icon.svg'])

/**
 * Whitelist classes. Each entry says what it excuses and why, and is checked for
 * staleness (see `checkWhitelist()`), so it cannot outlive its reason.
 */
export const WHITELIST = Object.freeze([
  {
    kind: 'glob',
    pattern: /\*/,
    reason: '文档用 glob 举例（如 `scripts/*-record.json`），不是一个具体文件；条目必须在写到当日仍能匹配到 ≥1 个真实文件，否则作废',
  },
  {
    kind: 'host-repo',
    pattern: /^src\/client\/conversation-draft\.ts(?::\d+)?$/,
    reason: '`src/client/conversation-draft.ts` 这类路径属于 Harness 宿主仓库（app.asar 里的源码），不在本插件内；插件里若真出现 `src/client/` 则说明目录结构变了，须人工核对',
  },
])

/**
 * Classify one reference.
 *
 * @param {string} raw
 * @returns {{ reference: string, checkable: string|null, whitelist: string|null }}
 */
export function classifyReference(raw) {
  const reference = String(raw ?? '').trim()
  if (reference === '') return { reference, checkable: null, whitelist: 'empty' }
  for (const entry of WHITELIST) {
    if (entry.pattern.test(reference)) return { reference, checkable: null, whitelist: entry.kind }
  }
  // A line suffix is a line reference, not part of the path.
  const withoutSuffix = reference.replace(/:\d+(?:[-,]\d+)*$/, '')
  return { reference, checkable: withoutSuffix, whitelist: null }
}

/**
 * Every candidate path mentioned by one document, with the line it came from.
 *
 * @param {string} text
 * @param {string} filePath Path used in messages (repo-relative).
 * @returns {{ file: string, line: number, reference: string, checkable: string|null, whitelist: string|null, source: 'backtick'|'tree'|'command' }[]}
 */
export function extractReferences(text, filePath) {
  const found = []
  const lines = String(text ?? '').split('\n')
  const record = (raw, line, source) => {
    const reference = raw.replace(/[`'"，。；、）)]+$/g, '').trim()
    if (reference === '') return
    const classified = classifyReference(reference)
    if (classified.checkable === null && classified.whitelist === null) return
    found.push({ file: filePath, line, source, ...classified })
  }

  const directories = []
  for (const [index, line] of lines.entries()) {
    const lineNumber = index + 1
    // Resolve nested names only inside a documented repository directory.
    const tree = /^((?:[│ ]   )*)[├└]──\s+([^\s#]+)/.exec(line)
    if (tree) {
      const depth = tree[1].length / 4
      directories.length = depth
      const name = tree[2]
      const parent = depth === 0 ? '' : directories[depth - 1]
      if (parent !== undefined) {
        const relative = parent + name
        if (KNOWN_ROOTS.some((root) => relative.startsWith(root)) || ROOT_FILES.has(relative)) {
          record(relative, lineNumber, 'tree')
          if (relative.endsWith('/')) directories[depth] = relative
        }
      }
    } else if (!line.startsWith('│')) {
      directories.length = 0
    }
    // Check script and test paths in the runnable Node examples as well.
    if (/^\s*node\s/.test(line)) {
      for (const token of line.trim().split(/\s+/)) {
        if (/^(?:test|scripts)\//.test(token)) record(token, lineNumber, 'command')
      }
    }
    // 2) backticked tokens
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      const token = match[1].trim()
      const isRoot = KNOWN_ROOTS.some((root) => token.startsWith(root))
      const isRootFile = ROOT_FILES.has(token.replace(/:\d+(?:[-,]\d+)*$/, ''))
      if (!isRoot && !isRootFile) continue
      record(token, lineNumber, 'backtick')
    }
  }
  return found
}

/**
 * Resolve references only inside the standalone checkout.
 */
export function resolveReference(reference, { pluginRoot = PLUGIN_ROOT } = {}) {
  const relative = reference.replace(/:\d+(?:[-,]\d+)*$/, '')
  const candidate = path.resolve(pluginRoot, relative)
  const inside = !relative.split(/[\\/]/).includes('..') && !path.isAbsolute(relative)
  if (inside && fs.existsSync(candidate)) return { exists: true, resolved: candidate }
  return { exists: false, resolved: null }
}

export function documents({ pluginRoot = PLUGIN_ROOT } = {}) {
  const files = [path.join(pluginRoot, 'README.md')]
  for (const dir of ['docs', 'skills']) {
    const base = path.join(pluginRoot, dir)
    if (!fs.existsSync(base)) continue
    for (const entry of fs.readdirSync(base, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.md')) files.push(path.join(entry.parentPath, entry.name))
    }
  }
  return files.sort()
}

/**
 * Run the whole check.
 *
 * @param {{
 *   pluginRoot?: string,
 *   texts?: { file: string, text: string }[],
 * }} [options] `texts` replaces the on-disk documents (used by the tests).
 * @returns {{
 *   scanned: string[],
 *   references: number,
 *   whitelisted: Record<string, number>,
 *   violations: { file: string, line: number, reference: string }[],
 *   whitelistIssues: { kind: string, pattern: string, reason: string, problem: string }[],
 *   counts: { ok: number, whitelisted: number, missing: number },
 * }}
 */
export function check(options = {}) {
  const roots = { pluginRoot: options.pluginRoot ?? PLUGIN_ROOT }
  const sources = options.texts
    ?? documents(roots).map((absolute) => ({
      file: path.relative(roots.pluginRoot, absolute).split(path.sep).join('/'),
      text: fs.readFileSync(absolute, 'utf8'),
    }))

  const violations = []
  const whitelisted = {}
  const seen = new Map()
  let references = 0
  let ok = 0

  for (const source of sources) {
    for (const entry of extractReferences(source.text, source.file)) {
      references += 1
      if (entry.checkable === null) {
        whitelisted[entry.whitelist] = (whitelisted[entry.whitelist] ?? 0) + 1
        // Remember glob references so their whitelist entry can be checked.
        if (entry.whitelist === 'glob') {
          const key = `glob:${entry.reference}`
          seen.set(key, (seen.get(key) ?? 0) + 1)
        }
        continue
      }
      const resolved = resolveReference(entry.checkable, roots)
      if (resolved.exists) {
        ok += 1
        continue
      }
      violations.push({ file: entry.file, line: entry.line, reference: entry.reference, source: entry.source })
    }
  }

  return {
    scanned: sources.map((source) => source.file),
    references,
    whitelisted,
    violations,
    whitelistIssues: checkWhitelist({ roots, violations, whitelisted, globs: seen, sources }),
    counts: { ok, whitelisted: Object.values(whitelisted).reduce((sum, n) => sum + n, 0), missing: violations.length },
  }
}

/**
 * A whitelist entry that no longer does any work is documentation debt of the
 * worst kind: it keeps hiding things nobody can see any more.
 *
 * @param {{ roots: object, violations: object[], whitelisted: Record<string, number>, globs: Map<string, number>, sources: object[] }} input
 * @returns {{ kind: string, pattern: string, reason: string, problem: string }[]}
 */
export function checkWhitelist(input) {
  const issues = []
  for (const entry of WHITELIST) {
    const used = input.whitelisted[entry.kind] ?? 0
    if (used === 0) {
      issues.push({
        kind: entry.kind,
        pattern: String(entry.pattern),
        reason: entry.reason,
        problem: '白名单条目没有任何文档再引用，已失效——删掉它（否则它只会掩盖将来的问题）',
      })
      continue
    }
    if (entry.kind === 'glob') {
      // Every glob the docs use must match at least one real file.
      for (const [key, count] of input.globs) {
        const reference = key.slice('glob:'.length)
        const matches = globMatches(reference, input.roots)
        if (matches === 0) {
          issues.push({
            kind: entry.kind,
            pattern: reference,
            reason: entry.reason,
            problem: `文档引用的 glob（${count} 次）已经匹配不到任何真实文件——写法过期了，改文档或删条目`,
          })
        }
      }
    }
    if (entry.kind === 'host-repo') {
      const insidePlugin = path.join(input.roots.pluginRoot ?? PLUGIN_ROOT, 'src', 'client')
      if (fs.existsSync(insidePlugin)) {
        issues.push({
          kind: entry.kind,
          pattern: String(entry.pattern),
          reason: entry.reason,
          problem: '插件里出现了 src/client/ 目录——宿主路径豁免不再成立，须人工核对文档引用',
        })
      }
    }
  }
  return issues
}

/**
 * Number of real files matching a simple glob (single `*` per segment).
 *
 * @param {string} reference
 * @param {{ pluginRoot?: string }} roots
 * @returns {number}
 */
export function globMatches(reference, roots = {}) {
  const pluginRoot = roots.pluginRoot ?? PLUGIN_ROOT
  const pattern = reference.trim()
  const segments = pattern.split('/')
  const walk = (base, index) => {
    if (index === segments.length) return fs.existsSync(base) ? 1 : 0
    const segment = segments[index]
    const current = path.join(base, segment)
    if (segment === '**') {
      // `**` matches every file at this level and below. A trailing `**` is the
      // common documentation style (`src/ingest/**` = "everything under there"),
      // so it counts files, never the directories on the way down.
      const countFiles = (dir) => {
        let total = 0
        for (const entry of safeReaddir(dir)) {
          const child = path.join(dir, entry)
          if (fs.statSync(child).isDirectory()) total += countFiles(child)
          else total += 1
        }
        return total
      }
      if (index + 1 === segments.length) return countFiles(base)
      return walk(base, index + 1)
    }
    if (!segment.includes('*')) return walk(current, index + 1)
    const regex = new RegExp(`^${segment.split('*').map((chunk) => chunk.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`)
    let total = 0
    for (const entry of safeReaddir(base)) {
      if (regex.test(entry)) total += walk(path.join(base, entry), index + 1)
    }
    return total
  }
  if (!pattern.includes('/') || segments.includes('..') || path.isAbsolute(pattern)) return 0
  return walk(pluginRoot, 0)
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir).filter((entry) => entry !== 'node_modules' && !entry.startsWith('.'))
  } catch {
    return []
  }
}

/**
 * Human-readable report; `--check` exits non-zero when anything is wrong.
 *
 * @param {ReturnType<typeof check>} result
 * @returns {string}
 */
export function report(result) {
  const lines = []
  lines.push(`扫描文档 ${result.scanned.length} 个：${result.scanned.join('、')}`)
  lines.push(`引用 ${result.references} 条 → 存在 ${result.counts.ok}、白名单 ${result.counts.whitelisted}、缺失 ${result.counts.missing}`)
  lines.push(`白名单命中分类：${Object.entries(result.whitelisted).map(([kind, n]) => `${kind}×${n}`).join('、') || '（无）'}`)
  for (const violation of result.violations) {
    lines.push(`  ✗ ${violation.file}:${violation.line} → ${violation.reference}（不存在）`)
  }
  for (const issue of result.whitelistIssues) {
    lines.push(`  ✗ 白名单[${issue.kind} ${issue.pattern}]：${issue.problem}`)
  }
  return lines.join('\n')
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const result = check()
  console.log(report(result))
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2))
  process.exit(result.violations.length === 0 && result.whitelistIssues.length === 0 ? 0 : 1)
}
