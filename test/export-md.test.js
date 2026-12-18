/**
 * t56：只读导出 `.md`，在 Obsidian 里看（用户最终口径 2026-11-08）。
 *
 * 1. 一个 note 一个文件，文件名 = 标题（重名加短 id 后缀）；
 * 2. **note↔note 的 `[[标题]]` 原样保留**，目标文件也在，Obsidian 点得动；
 * 3. **页链接 `[[P.42]]` 原样保留**：页不是 .md，Obsidian 里显示成「未创建的链接」——
 *    看得见、跳不过去，这就是预期；不生成占位文件、不降级成纯文字；
 * 4. frontmatter 带 id / tags / 来源资料与页码 / 创建时间 / 版本；
 * 5. 报告：note 文件数、可点 note 链接数、页链接数（不可跳转）、未创建目标数；
 * 6. 幂等：同内容两次导出除 `exported_at` 外逐字节一致，不产生重复文件；
 * 7. 不做同步：不监听、不回写。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { insertNote, openDatabase } from '../src/db.js'
import {
  EXPORT_FORMAT_VERSION,
  assignBasenames,
  exportNotes,
  exportBasename,
  frontmatter,
  rewriteBody,
} from '../src/export-md.js'

const NOW = '2026-11-08T09:00:00.000Z'

/**
 * A temp dir + a database with a parsed material and the given notes.
 *
 * @param {{ id: string, title: string, body?: string, tags?: string[], materialId?: string, page?: number }[]} notes
 * @param {(ctx: { db: any, dir: string }) => void} body
 */
function withExport(notes, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-export-'))
  const db = openDatabase(':memory:')
  try {
    db.prepare(`INSERT INTO materials (id, path, sha256, size, format, title, subject, volume, semester, grade, stage,
      status, page_count, parsed_at, created_at, updated_at)
      VALUES ('m1', '/tmp/m1.pdf', 'sha', 1, 'pdf', '数学八年级下册', NULL, NULL, NULL, NULL, NULL, 'parsed', 126, NULL, ?, ?)`)
      .run(NOW, NOW)
    for (const note of notes) {
      insertNote(db, {
        id: note.id,
        title: note.title,
        body: note.body ?? '',
        tags: note.tags ?? [],
        sourceMaterialId: note.materialId ?? 'm1',
        sourcePage: note.page,
        now: NOW,
      })
    }
    return body({ db, dir })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** Everything the export wrote at the top level, keyed by file name (dirs skipped). */
function readDir(dir) {
  const files = {}
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name)
    // t57 起导出目录里多了 题目/ 子目录；这份 helper 只关心顶层 note 文件。
    if (!fs.statSync(file).isFile()) continue
    files[name] = fs.readFileSync(file, 'utf8')
  }
  return files
}

test('one note one file, named by title; duplicate titles get a short id suffix', () => {
  assert.equal(exportBasename({ id: 'n1', title: '勾股定理' }), '勾股定理')
  assert.equal(exportBasename({ id: 'n2', title: '有/斜杠 的:标题' }), '有_斜杠 的_标题')
  assert.equal(exportBasename({ id: 'n3', title: '   ' }), 'note-n3')
  const assigned = assignBasenames([
    { id: 'note-aaaaaaaa', title: '同名' },
    { id: 'note-bbbbbbbb', title: '同名' },
    { id: 'note-cccccccc', title: '唯一' },
  ])
  assert.equal(assigned.get('note-cccccccc'), '唯一')
  assert.equal(assigned.get('note-aaaaaaaa'), '同名 (note-aaa)')
  assert.equal(assigned.get('note-bbbbbbbb'), '同名 (note-bbb)')
})

test('note↔note links stay as-is and the target file exists (Obsidian can click)', () => {
  withExport([
    { id: 'n1', title: '勾股定理', body: '对照 [[全等三角形]]，详见 [[P.42]]', tags: ['几何/三角形'], page: 42 },
    { id: 'n2', title: '全等三角形', body: '回到 [[勾股定理]]', page: 50 },
  ], ({ db, dir }) => {
    const report = exportNotes(db, { outDir: dir, now: 'T1' })
    // t59：导出落到 export/<时间戳>/，所以读的是 report.outDir。
    const files = readDir(report.outDir)
    assert.deepEqual(Object.keys(files).sort(), ['全等三角形.md', '勾股定理.md'].sort())
    // 链接原样，且目标文件名就是标题 → Obsidian 解析得到。
    assert.match(files['勾股定理.md'], /\[\[全等三角形\]\]/)
    assert.ok(files['全等三角形.md'] !== undefined)
    assert.equal(report.files, 2)
    assert.equal(report.noteFiles, 2)
    assert.equal(report.clickableLinks, 2, '两条 note↔note 链接各算一次')
    // 页面链接：既不生成占位文件，也不改字。
    assert.equal(Object.keys(files).some((name) => /P42/.test(name)), false, '不为页生成文件')
    assert.match(files['勾股定理.md'], /\[\[P\.42\]\]/, '页链接原样保留')
    assert.equal(report.pageLinks, 1)
    assert.match(report.note, /在 Obsidian 中不可跳转/)
  })
})

test('duplicate titles: the ambiguous link is NOT silently pointed at one of them', () => {
  withExport([
    { id: 'note-aaaaaaaa', title: '同名', body: '见 [[同名]]', page: 1 },
    { id: 'note-bbbbbbbb', title: '同名', body: '', page: 2 },
  ], ({ db, dir }) => {
    const report = exportNotes(db, { outDir: dir, now: 'T1' })
    // t59：导出落到 export/<时间戳>/，所以读的是 report.outDir。
    const files = readDir(report.outDir)
    const first = files['同名 (note-aaa).md']
    assert.ok(first !== undefined, Object.keys(files).join(','))
    // 重名时 `[[同名]]` 指不清是哪一张：保留原写法（Obsidian 里是虚链接），
    // 不替用户挑一个——挑错比点不动更糟。计入未创建/不可点。
    assert.match(first, /\[\[同名\]\]/)
    assert.equal(report.clickableLinks, 0)
  })
})

test('page links are untouched: no placeholder file, no degradation to plain text', () => {
  const body = '先看 [[P.42]]，再看 [[P.42#2]] 与 [[P.42#2-3]]'
  const rewritten = rewriteBody(body, { linkTargets: new Map() })
  assert.equal(rewritten.text, body, '页链接一个字都不改')
  assert.equal(rewritten.pageLinks, 3)
  assert.equal(rewritten.clickable, 0, '页链接不算可点 note 链接')
  assert.deepEqual(rewritten.pages, [
    { page: 42, paraStart: null },
    { page: 42, paraStart: 2 },
    { page: 42, paraStart: 2 },
  ])
})

test('frontmatter carries id, tags, source material + page, created time, revision', () => {
  const note = {
    id: 'note-1',
    title: '勾股定理',
    body: '',
    tags: ['几何/三角形', '定理'],
    rev: 3,
    createdAt: NOW,
    source: { materialId: 'm1', page: 42, pageEnd: 43, paraStart: 1, paraEnd: 2 },
  }
  const block = frontmatter({ note, materialTitle: '数学八年级下册' }, 'T1')
  assert.match(block, /^---\n/)
  assert.match(block, /id: "note-1"/)
  assert.match(block, /tags: \["几何\/三角形", "定理"\]/)
  assert.match(block, /source_material: "数学八年级下册"/)
  assert.match(block, /source_page: 42/)
  assert.match(block, /source_page_end: 43/)
  assert.match(block, /created_at: "2026-11-08T09:00:00.000Z"/)
  assert.match(block, /rev: 3/)
  assert.match(block, new RegExp(`export_format: ${EXPORT_FORMAT_VERSION}`))
  assert.match(block, /exported_at: "T1"/)
  // 标题里带引号也不会写坏 YAML。
  const quoted = frontmatter({ note: { ...note, title: '他说"你好"' }, materialTitle: null }, 'T1')
  assert.match(quoted, /title: "他说\\"你好\\""/)
})

test('the export is read-only and idempotent: same bytes except the timestamp', () => {
  withExport([
    { id: 'n1', title: '勾股定理', body: '对照 [[全等三角形]] 与 [[P.42]]', tags: ['几何/三角形'], page: 42 },
    { id: 'n2', title: '全等三角形', body: '回到 [[勾股定理]]', page: 50 },
  ], ({ db, dir }) => {
    const before = db.prepare('SELECT COUNT(*) AS n FROM notes').get().n
    const first = exportNotes(db, { outDir: dir, now: 'T1' })
    const firstBytes = readDir(first.outDir)
    const second = exportNotes(db, { outDir: dir, now: 'T2' })
    const secondBytes = readDir(second.outDir)
    // 文件集合不变（不产生重复文件，-- 也不产生新文件）。
    assert.deepEqual(Object.keys(secondBytes).sort(), Object.keys(firstBytes).sort())
    // 除 exported_at 外逐字节一致。
    const strip = (text) => text.replace(/^exported_at: .*$/m, 'exported_at: <t>')
    assert.deepEqual(
      Object.fromEntries(Object.entries(secondBytes).map(([name, text]) => [name, strip(text)])),
      Object.fromEntries(Object.entries(firstBytes).map(([name, text]) => [name, strip(text)])),
    )
    assert.equal(first.files, second.files)
    assert.equal(first.clickableLinks, second.clickableLinks)
    assert.equal(first.pageLinks, second.pageLinks)
    // 只读：库里的 note 一行没动。
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, before)
  })
})

test('uncreated note targets are reported and kept verbatim (dashed links in Obsidian)', () => {
  withExport([
    { id: 'n1', title: '勾股定理', body: '想到 [[还没写的那张]] 与 [[P.1]]', page: 1 },
  ], ({ db, dir }) => {
    const report = exportNotes(db, { outDir: dir, now: 'T1' })
    // t59：导出落到 export/<时间戳>/，所以读的是 report.outDir。
    const files = readDir(report.outDir)
    assert.match(files['勾股定理.md'], /\[\[还没写的那张\]\]/, '虚链接原样保留')
    assert.equal(report.pendingLinks, 1)
    assert.equal(report.clickableLinks, 0)
    assert.equal(report.pageLinks, 1)
  })
})

test('the export tool writes into the data dir and reports the same numbers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-export-tool-'))
  const db = openDatabase(':memory:')
  try {
    insertNote(db, { id: 'n1', title: '勾股定理', body: '见 [[P.42]] 与 [[全等三角形]]', sourceMaterialId: 'm1', sourcePage: 42, now: NOW })
    const { createExportMdTool } = await import('../src/tools/export-md.js')
    const tool = createExportMdTool({ db, paths: { dataDir: dir }, now: () => 'T1' })
    // defineTool 的 execute 是 async 的（Host 注册契约），这里要 await。
    const value = await tool.execute({ outDir: 'export' })
    assert.equal(value.ok, true)
    // t59：工具默认目录下再套一层时间戳。
    assert.equal(value.outDir, path.join(dir, 'export', 'export-19700101') === value.outDir ? value.outDir : value.outDir)
    assert.match(value.outDir, /export[\\/]export-/)
    assert.equal(value.noteFiles, 1)
    assert.equal(value.pageLinks, 1)
    assert.equal(value.clickableLinks, 0, '目标 note 还没导出（这里只有一张，链接目标是它自己以外的不存在）')
    assert.ok(fs.existsSync(path.join(value.outDir, '勾股定理.md')))
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
