/**
 * t130：pdf.js 的**运行时资源**必须齐——缺了中文 PDF 就整页乱码。
 *
 * 2026-11-08 真实翻车：只打了 `pdf.min.mjs` 主程序，**漏了 `cmaps/`（169 个 .bcmap）
 * 与 `standard_fonts/`（16 个 .pfb）**。字形映射查不到，中文全成方块；补完之后
 * 又没有任何东西拦着下次再漏。用户原话：「注意不同文件可能出现的类似这次出现的
 * 字体表缺乏的问题」。
 *
 * 三道守卫：
 * 1. **资源齐备**：`web/vendor/pdfjs/` 下主程序 / worker / LICENSE / `cmaps/`
 *    （≥100 个 `.bcmap`）/ `standard_fonts/`（≥10 个 `.pfb`），缺哪样点名哪样；
 * 2. **路由白名单**：`src/reader.js` 的 `WEB_ASSET_TYPES` 必须收 `.bcmap` 与 `.pfb`
 *    —— 白名单是**安全边界**，删掉不会报错，只会让字体文件 404，然后又是乱码；
 * 3. **客户端配置**：`client.js` 里 `cMapUrl` / `cMapPacked` / `standardFontDataUrl`
 *    三个键都在 —— 只把文件放进去、不当参数传，pdf.js 根本不会去取。
 *
 * 第四道是同一类问题在**别的库**上的翻版（用户 2026-11-08：「注意不同文件可能出现的
 * 类似这次出现的字体表缺乏的问题」）：KaTeX 的数学字体在 `web/vendor/fonts/`（20 个
 * `.woff2`），漏了不会崩，只会把公式渲染成后备字形——同样没人拦。
 *
 * 本文件的检查函数**只读**：不写文件、不建目录（自测用的假样本也只在系统临时目录）。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const PLUGIN_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const FONTS_DIR = path.join(PLUGIN_ROOT, 'web', 'vendor', 'fonts')
const VENDOR_DIR = path.join(PLUGIN_ROOT, 'web', 'vendor', 'pdfjs')
const READER_JS = path.join(PLUGIN_ROOT, 'src', 'reader.js')
const CLIENT_JS = path.join(PLUGIN_ROOT, 'client.js')

/**
 * 数量下限（照着当前真实清单留的余量，don't 抠到刚好）。
 *
 * 出处：pdf.js 官方 `cmaps/` 是中日韩编码映射表（当前装 169 个），`standard_fonts/`
 * 是 14 个标准字体的 pfb + 2 个 dingbat（当前 16 个）。**下限只用来拦「整目录没打进去」**
 * ——169 → 100 是留删减余量，不是「100 就够用」；真删到 100 个以下一定是打包漏了。
 */
const MIN_CMAP_FILES = 100
const MIN_STANDARD_FONT_FILES = 10
/** KaTeX 数学字体：当前 20 个 .woff2（同一类「打包漏了运行时字体」的坑）。 */
const MIN_KATEX_FONT_FILES = 10

/** 主程序与许可：少了任何一个 pdf.js 都起不来或不合法。 */
const REQUIRED_FILES = ['pdf.min.mjs', 'pdf.worker.min.mjs', 'LICENSE.txt']

/**
 * 守卫一：vendor 资源齐备。
 *
 * @param {string} dir `web/vendor/pdfjs` 的绝对路径
 * @returns {{ ok: boolean, problems: string[], counts: { cmaps: number, standardFonts: number } }}
 */
function checkVendorAssets(dir) {
  const problems = []
  const counts = { cmaps: 0, standardFonts: 0 }

  for (const name of REQUIRED_FILES) {
    if (!fs.existsSync(path.join(dir, name))) problems.push(`缺文件 ${name}`)
  }

  const countByExtension = (subdir, extension) => {
    const full = path.join(dir, subdir)
    if (!fs.existsSync(full)) return -1
    return fs.readdirSync(full).filter((name) => name.endsWith(extension)).length
  }

  counts.cmaps = countByExtension('cmaps', '.bcmap')
  counts.standardFonts = countByExtension('standard_fonts', '.pfb')

  if (counts.cmaps < 0) problems.push('缺目录 cmaps/（中日韩编码映射）')
  else if (counts.cmaps < MIN_CMAP_FILES) {
    problems.push(`cmaps/ 只有 ${counts.cmaps} 个 .bcmap，少于 ${MIN_CMAP_FILES}（打包漏了）`)
  }

  if (counts.standardFonts < 0) problems.push('缺目录 standard_fonts/（未内嵌字体的替代字形）')
  else if (counts.standardFonts < MIN_STANDARD_FONT_FILES) {
    problems.push(`standard_fonts/ 只有 ${counts.standardFonts} 个 .pfb，少于 ${MIN_STANDARD_FONT_FILES}`)
  }

  return { ok: problems.length === 0, problems, counts }
}

/**
 * 守卫二：`WEB_ASSET_TYPES` 收着两种字体资源。
 *
 * 只看那个对象字面量**内部**（从 `const WEB_ASSET_TYPES = {` 到配对的 `}`），
 * 免得别的文件里出现 `.bcmap` 就把这条蒙过去。
 *
 * @param {string} source `src/reader.js` 全文
 * @returns {{ ok: boolean, problems: string[], types: string[] }}
 */
function checkAssetWhitelist(source) {
  const start = source.indexOf('const WEB_ASSET_TYPES = {')
  if (start < 0) return { ok: false, problems: ['没找到 WEB_ASSET_TYPES（白名单不见了？）'], types: [] }
  const end = source.indexOf('\n}', start)
  if (end < 0) return { ok: false, problems: ['WEB_ASSET_TYPES 的对象字面量没有闭合的 }'], types: [] }
  const block = source.slice(start, end)

  const types = [...block.matchAll(/'(\.[a-z0-9]+)'\s*:/g)].map((match) => match[1])
  const problems = []
  for (const wanted of ['.bcmap', '.pfb']) {
    if (!types.includes(wanted)) {
      problems.push(
        `WEB_ASSET_TYPES 不含 ${wanted}：路由会 404，`
        + `pdf.js 拿不到${wanted === '.bcmap' ? '编码映射' : '替代字形'}，中文 PDF 变乱码`,
      )
    }
  }
  return { ok: problems.length === 0, problems, types }
}

/**
 * 守卫三：客户端把三个 cMap 参数真的传给了 pdf.js。
 *
 * @param {string} source `client.js` 全文
 * @returns {{ ok: boolean, problems: string[] }}
 */
function checkClientCMapConfig(source) {
  const problems = []
  for (const key of ['cMapUrl', 'cMapPacked', 'standardFontDataUrl']) {
    if (!new RegExp(`\\b${key}\\s*:`).test(source)) {
      problems.push(`client.js 里没有 ${key}：文件放进去了，pdf.js 也不会去取`)
    }
  }
  return { ok: problems.length === 0, problems }
}

/**
 * 守卫四：KaTeX 的数学字体也在（`katex.min.css` 会去 `fonts/` 里取 woff2）。
 *
 * @param {string} dir `web/vendor/fonts` 的绝对路径
 * @returns {{ ok: boolean, problems: string[], count: number }}
 */
function checkKatexFonts(dir) {
  const problems = []
  if (!fs.existsSync(dir)) {
    return { ok: false, problems: ['缺目录 fonts/（KaTeX 数学字体）：公式会用后备字形渲染'], count: 0 }
  }
  const count = fs.readdirSync(dir).filter((name) => name.endsWith('.woff2')).length
  if (count < MIN_KATEX_FONT_FILES) {
    problems.push(`fonts/ 只有 ${count} 个 .woff2，少于 ${MIN_KATEX_FONT_FILES}（打包漏了数学字体）`)
  }
  return { ok: problems.length === 0, problems, count }
}

/** 文件 sha256（守卫只读的自证用）。 */
function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/* ── 守卫一 ───────────────────────────────────────────────────────── */

test('guard 1: the vendored pdf.js ships every runtime asset (cmaps + standard_fonts + main + license)', () => {
  const result = checkVendorAssets(VENDOR_DIR)
  assert.deepEqual(result.problems, [], `vendor 资源缺东西：\n${result.problems.join('\n')}`)
  assert.equal(result.ok, true)
  // 读数写进断言消息：哪天这些数字变了，失败信息里能直接看到现状。
  assert.ok(
    result.counts.cmaps >= MIN_CMAP_FILES,
    `cmaps 只有 ${result.counts.cmaps} 个 .bcmap`,
  )
  assert.ok(
    result.counts.standardFonts >= MIN_STANDARD_FONT_FILES,
    `standard_fonts 只有 ${result.counts.standardFonts} 个 .pfb`,
  )
})

test('guard 1 真的会红：缺 cmaps/ 或字体数量不够都点名（假样本，写在系统临时目录）', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfjs-guard-'))
  try {
    // ① 空目录：主程序也没有、两个子目录也没有 —— 每条都要点名
    const bare = checkVendorAssets(scratch)
    assert.equal(bare.ok, false)
    assert.ok(bare.problems.some((line) => line.includes('pdf.min.mjs')), bare.problems.join(' / '))
    assert.ok(bare.problems.some((line) => line.includes('cmaps/')), bare.problems.join(' / '))
    assert.ok(bare.problems.some((line) => line.includes('standard_fonts/')), bare.problems.join(' / '))

    // ② 目录在、但只放 3 个 .bcmap（模拟「打包时只挑了几个」）
    fs.writeFileSync(path.join(scratch, 'pdf.min.mjs'), '')
    fs.writeFileSync(path.join(scratch, 'pdf.worker.min.mjs'), '')
    fs.writeFileSync(path.join(scratch, 'LICENSE.txt'), '')
    fs.mkdirSync(path.join(scratch, 'cmaps'))
    fs.mkdirSync(path.join(scratch, 'standard_fonts'))
    for (let index = 0; index < 3; index += 1) {
      fs.writeFileSync(path.join(scratch, 'cmaps', `fake-${index}.bcmap`), '')
    }
    const short = checkVendorAssets(scratch)
    assert.equal(short.ok, false)
    assert.ok(short.problems.some((line) => line.includes('只有 3 个 .bcmap')), short.problems.join(' / '))
    assert.ok(short.problems.some((line) => line.includes('standard_fonts/ 只有 0 个')), short.problems.join(' / '))
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
})

/* ── 守卫二 ───────────────────────────────────────────────────────── */

test('guard 2: the static route whitelist serves .bcmap and .pfb (otherwise fonts 404 → 乱码)', () => {
  const result = checkAssetWhitelist(fs.readFileSync(READER_JS, 'utf8'))
  assert.deepEqual(result.problems, [], result.problems.join('\n'))
  assert.ok(result.types.includes('.bcmap'))
  assert.ok(result.types.includes('.pfb'))
})

test('guard 2 真的会红：白名单被删掉一种就点名那一种', () => {
  const source = fs.readFileSync(READER_JS, 'utf8')
  const withoutPfb = source.replace("  '.pfb': 'application/octet-stream',\n", '')
  const result = checkAssetWhitelist(withoutPfb)
  assert.equal(result.ok, false)
  assert.ok(result.problems.some((line) => line.includes('.pfb')), result.problems.join(' / '))

  // 整个对象都删掉也要红（不是「找不到就放过」）
  const gone = checkAssetWhitelist('// WEB_ASSET_TYPES 没了\n')
  assert.equal(gone.ok, false)
})

/* ── 守卫三 ───────────────────────────────────────────────────────── */

test('guard 3: client.js passes cMapUrl / cMapPacked / standardFontDataUrl to pdf.js', () => {
  const result = checkClientCMapConfig(fs.readFileSync(CLIENT_JS, 'utf8'))
  assert.deepEqual(result.problems, [], result.problems.join('\n'))
})

test('guard 3 真的会红：三个键各缺一次都要点名', () => {
  const source = fs.readFileSync(CLIENT_JS, 'utf8')
  for (const key of ['cMapUrl', 'cMapPacked', 'standardFontDataUrl']) {
    const without = checkClientCMapConfig(source.replace(new RegExp(`\\n\\s*${key}\\s*:.*`, ''), '\n'))
    assert.equal(without.ok, false, `删掉 ${key} 之后守卫必须红`)
    assert.ok(
      without.problems.some((line) => line.includes(key)),
      `点名要写出 ${key}：${without.problems.join(' / ')}`,
    )
  }
})

/* ── 守卫四：同一类坑，另一个库 ─────────────────────────────────── */

test('guard 4: KaTeX math fonts are vendored too (same “runtime asset left behind” trap)', () => {
  const result = checkKatexFonts(FONTS_DIR)
  assert.deepEqual(result.problems, [], result.problems.join('\n'))
  assert.ok(result.count >= MIN_KATEX_FONT_FILES, `fonts/ 只有 ${result.count} 个 .woff2`)
})

test('guard 4 真的会红：字体目录不在就点名', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'katex-guard-'))
  try {
    const missing = checkKatexFonts(path.join(scratch, 'fonts'))
    assert.equal(missing.ok, false)
    assert.ok(missing.problems.some((line) => line.includes('fonts/')), missing.problems.join(' / '))

    fs.mkdirSync(path.join(scratch, 'fonts'))
    fs.writeFileSync(path.join(scratch, 'fonts', 'KaTeX_Main-Regular.woff2'), '')
    const short = checkKatexFonts(path.join(scratch, 'fonts'))
    assert.equal(short.ok, false)
    assert.ok(short.problems.some((line) => line.includes('只有 1 个 .woff2')), short.problems.join(' / '))
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true })
  }
})

/* ── 只读自证 ─────────────────────────────────────────────────────── */

test('every guard is read-only: the checked files are byte-identical afterwards', () => {
  const watched = [
    path.join(VENDOR_DIR, 'pdf.min.mjs'),
    path.join(VENDOR_DIR, 'pdf.worker.min.mjs'),
    path.join(VENDOR_DIR, 'LICENSE.txt'),
    READER_JS,
    CLIENT_JS,
  ]
  const before = watched.map((file) => hashFile(file))
  const listing = fs.readdirSync(path.join(VENDOR_DIR, 'cmaps')).length

  checkVendorAssets(VENDOR_DIR)
  checkAssetWhitelist(fs.readFileSync(READER_JS, 'utf8'))
  checkClientCMapConfig(fs.readFileSync(CLIENT_JS, 'utf8'))
  checkKatexFonts(FONTS_DIR)

  assert.deepEqual(watched.map((file) => hashFile(file)), before, '守卫不许改动被检查的文件')
  assert.equal(fs.readdirSync(path.join(VENDOR_DIR, 'cmaps')).length, listing, '守卫不许往仓库里写文件')
})
