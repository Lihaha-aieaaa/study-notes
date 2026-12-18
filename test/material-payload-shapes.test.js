/**
 * t137：材料接口必须把 **PPTX 的版式**一起交出去。
 *
 * 2026-11-08 的真实故障：摄取层已经算好了每页的 `shapes` 与 `size`（缓存里首页
 * 3 个形状、`aspect=1.7777`），渲染代码也写好了，但 `/study-notes/material/<id>`
 * **把这两个字段丢了** → 前端只能落「没有版式数据」的降级态。用户看到的是
 * 「PPT 打不开版式」。
 *
 * 这里钉住四件事：
 * 1. PPTX 页带 `shapes[]`（`kind`/`role`/`box`/`paragraphs`/`image`）与
 *    `size.{cx,cy,aspect}`；PDF 页**不带**这两个键（它没有版式可画）；
 * 2. 形状只给渲染用得到的字段（白名单），不许把整页 XML 或摄取层的内部字段塞进来；
 * 3. 单页形状超过 200 个就截断，并在 `warnings` 里说一句（不静默）；
 * 4. 已有字段（`text`/`figures`/`pageCount`/`truncated`/`unit`）一个都没变。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { openDatabase } from '../src/db.js'
import { MAX_PAGE_SHAPES, materialPayload } from '../src/material-api.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { ensureLayout, layout } from '../src/paths.js'
import { buildFixturePptx } from '../test-support/office-fixture.js'
import { buildOrderFixturePdf } from '../test-support/pdf-fixture.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** 一个临时数据目录 + 内存库；`body` 结束后全部清掉。 */
async function withPayload(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-shapes-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  try {
    return await body({ dir, paths, db })
  } finally {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** 注册一个文件并取回它的 payload。 */
function payloadFor(db, paths, file, options = {}) {
  const row = registerMaterial(db, file)
  return materialPayload(db, paths, row.id, options)
}

test('a PPTX page comes back with its shapes and slide size — the field that was being dropped', async () => {
  await withPayload(({ dir, paths, db }) => {
    const deck = path.join(dir, 'sixteen-nine.pptx')
    fs.writeFileSync(deck, buildFixturePptx())

    const payload = payloadFor(db, paths, deck)
    assert.equal(payload.ok, true)
    assert.equal(payload.material.format, 'pptx')

    const first = payload.pages[0]
    assert.ok(Array.isArray(first.shapes), '每页必须带 shapes 数组')
    assert.ok(first.shapes.length > 0, `首页至少有形状，实际 ${first.shapes.length}`)

    // 幻灯片尺寸：这份 fixture 没写 sldSz，法是用 16:9 兜底 → 1.777…
    assert.ok(first.size, '每页必须带 size')
    for (const key of ['cx', 'cy', 'aspect']) assert.equal(typeof first.size[key], 'number', `size.${key} 要是数字`)
    assert.ok(Math.abs(first.size.aspect - 1.7777) < 0.001, `aspect 应是 16:9，实际 ${first.size.aspect}`)
    assert.ok(Math.abs(first.size.aspect - first.size.cx / first.size.cy) < 1e-9, 'aspect 必须等于 cx/cy')
  })
})

test('a 4:3 deck reports its own aspect, not a hardcoded 16:9', async () => {
  await withPayload(({ paths, db }) => {
    const payload = payloadFor(db, paths, path.join(HERE, 'fixtures', 'python-pptx-deck.pptx'))
    assert.equal(payload.ok, true)
    const first = payload.pages[0]
    assert.ok(first.shapes.length > 0)
    // 这份 fixture 的 sldSz 是 4:3；如果这里也报 1.777，说明尺寸没读到、用了兜底。
    assert.ok(Math.abs(first.size.aspect - 4 / 3) < 0.001, `aspect 应是 4:3，实际 ${first.size.aspect}`)

    // 图片形状只交出一个能拼进 URL 的字符串（不是 blob 元数据对象）
    const pictures = payload.pages.flatMap((page) => page.shapes).filter((shape) => shape.kind === 'picture')
    assert.ok(pictures.length > 0, '这份 deck 有图片形状')
    for (const picture of pictures) {
      assert.equal(typeof picture.image, 'string', `image 应是字符串，实际 ${JSON.stringify(picture.image)}`)
      assert.doesNotMatch(picture.image, /\[object Object\]/)
    }
  })
})

test('shapes carry only the fields the renderer reads — no page XML, no ingest internals', async () => {
  await withPayload(({ dir, paths, db }) => {
    const deck = path.join(dir, 'fields.pptx')
    fs.writeFileSync(deck, buildFixturePptx())
    const payload = payloadFor(db, paths, deck)

    const allowedShapeKeys = new Set(['kind', 'role', 'box', 'paragraphs', 'image'])
    for (const shape of payload.pages.flatMap((page) => page.shapes)) {
      for (const key of Object.keys(shape)) {
        assert.ok(allowedShapeKeys.has(key), `形状里多出了不该出去的字段：${key}`)
      }
      assert.deepEqual(Object.keys(shape.box).sort(), ['approx', 'h', 'w', 'x', 'y'])
      for (const paragraph of shape.paragraphs) {
        assert.deepEqual(Object.keys(paragraph).sort(), ['level', 'runs'])
        for (const run of paragraph.runs) {
          assert.ok(['bold', 'sizePt', 'text'].every((key) => key in run), '每个 run 只该有 text/sizePt/bold')
          assert.ok(Object.keys(run).length <= 3, `run 多了字段：${Object.keys(run)}`)
        }
      }
    }

    // 整页 XML 绝不能出现在响应里（体积与隐私）
    const serialised = JSON.stringify(payload)
    assert.doesNotMatch(serialised, /<p:sld|<a:t>|<p:txBody/, '响应里不许夹带整页 XML')
    assert.ok(serialised.length < 200_000, `这份 payload 不该这么大：${serialised.length} 字节`)
  })
})

test('over 200 shapes on one page are truncated to 200, and the warnings say so', async () => {
  await withPayload(({ dir, paths, db }) => {
    // 用一份真实文件登记（payload 需要 materials 行），但把「解析结果」换掉。
    const deck = path.join(dir, 'many.pptx')
    fs.writeFileSync(deck, buildFixturePptx())
    const row = registerMaterial(db, deck)

    const shapes = Array.from({ length: 250 }, (_, index) => ({
      kind: 'text',
      role: index === 0 ? 'title' : 'body',
      box: { x: index / 1000, y: 0, w: 0.5, h: 0.1, approx: false },
      paragraphs: [{ level: 1, runs: [{ text: `形状 ${index}`, sizePt: 14, bold: false }], text: `形状 ${index}` }],
    }))
    const fakeIngest = () => ({
      format: 'pptx',
      unit: 'slide',
      status: 'parsed',
      sha256: 'deadbeef',
      pageCount: 1,
      avgCharsPerPage: 10,
      textAvailable: true,
      scanned: false,
      stats: {},
      warnings: ['摄取层自己的一条警告'],
      pages: [{
        index: 1,
        text: '一页有 250 个形状',
        chars: 10,
        placeholders: { image: 0, formula: 0, unmapped: 0 },
        images: [],
        shapes,
        size: { cx: 12192000, cy: 6858000, aspect: 12192000 / 6858000 },
      }],
    })

    const payload = materialPayload(db, paths, row.id, { ingest: fakeIngest })
    assert.equal(payload.pages.length, 1)
    assert.equal(payload.pages[0].shapes.length, MAX_PAGE_SHAPES, '截断到 200')
    assert.equal(MAX_PAGE_SHAPES, 200, '这个数字是验收定的，不许悄悄改小\n')
    const about = payload.warnings.find((line) => line.includes('250') && line.includes('200'))
    assert.ok(about, `warnings 要说清截断：${JSON.stringify(payload.warnings)}`)
    // 摄取层自己的警告不能被截断逻辑吞掉
    assert.ok(payload.warnings.includes('摄取层自己的一条警告'))
  })
})

test('PDF pages carry no shapes/size, and the fields that already worked are untouched', async () => {
  await withPayload(({ dir, paths, db }) => {
    const pdf = path.join(dir, 'book.pdf')
    fs.writeFileSync(pdf, buildOrderFixturePdf())
    const payload = payloadFor(db, paths, pdf)

    assert.equal(payload.ok, true)
    assert.equal(payload.material.format, 'pdf')
    for (const page of payload.pages) {
      assert.equal('shapes' in page, false, 'PDF 页不许凭空长出 shapes')
      assert.equal('size' in page, false, 'PDF 页不许凭空长出 size')
    }

    // 原有字段一个都没动
    assert.equal(typeof payload.pageCount, 'number')
    assert.equal(typeof payload.truncated, 'boolean')
    assert.equal(typeof payload.unit, 'string')
    // `figures` 是一份**审计摘要**（不是数组）：found / extracted / distinctLabels…
    assert.equal(typeof payload.figures, 'object')
    assert.equal(typeof payload.figures.found, 'number')
    assert.ok(Array.isArray(payload.warnings))
    const first = payload.pages[0]
    for (const key of ['index', 'text', 'chars', 'placeholders', 'images']) {
      assert.ok(key in first, `页字段 ${key} 不能因为这次改动消失`)
    }
  })
})

test('a single page request (?page=) also carries shapes — the reader asks for one page at a time', async () => {
  await withPayload(({ dir, paths, db }) => {
    const deck = path.join(dir, 'single.pptx')
    fs.writeFileSync(deck, buildFixturePptx())
    const payload = payloadFor(db, paths, deck, { page: 1 })
    assert.equal(payload.pages.length, 1)
    assert.ok(payload.pages[0].shapes.length > 0, '单页请求也要带版式，否则打开第 1 页还是降级')
    assert.ok(payload.pages[0].size.aspect > 0)
  })
})
