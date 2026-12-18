/**
 * t111：PPTX 抽取要保留**版式几何**——形状框（占页面的比例）、字号、层级、
 * 图片位置、页尺寸。这样前端能按文件自己的坐标把幻灯片画回去，不必装
 * LibreOffice 之类的外部程序（用户 2026-11-08：不抄近路，要保证别人也跑得起来）。
 *
 * 这里自带一个 store-only 的 zip 写手（不压缩），造一份最小 pptx：
 * - 两个文本框：位置/宽度/字号都不同（2400 = 24pt 与 1200 = 12pt）
 * - 一个三级缩进的正文（lvl 0 / 1 / 2）
 * - 一张图片（r:embed 指向 ppt/media/image1.png）
 * - 一个**没有 a:xfrm** 的文本框（按 0,0 全宽处理并记 warning）
 *
 * 放在 src/ingest/ 而不是 test/：t108 正在改 test/，本单不碰它。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { extractPptx, readSlideSize, DEFAULT_FONT_PT } from '../src/ingest/pptx.js'

/* ── 一个够用的 zip 写手（store，不压缩）────────────────────────────── */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

/** @param {Buffer} buffer @returns {number} */
function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * @param {Record<string, string|Buffer>} parts archive path -> bytes
 * @returns {Buffer}
 */
function zipOf(parts) {
  const chunks = []
  const central = []
  let offset = 0
  for (const [name, value] of Object.entries(parts)) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8')
    const nameBytes = Buffer.from(name, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8) // store
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, nameBytes, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0, 8)
    entry.writeUInt16LE(0, 10)
    entry.writeUInt16LE(0, 12)
    entry.writeUInt16LE(0, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt16LE(0, 30)
    entry.writeUInt16LE(0, 32)
    entry.writeUInt16LE(0, 34)
    entry.writeUInt16LE(0, 36)
    entry.writeUInt32LE(0, 38)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const directory = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(Object.keys(parts).length, 8)
  end.writeUInt16LE(Object.keys(parts).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, directory, end])
}

/* ── 夹具：一份 4:3 的 1 页 pptx ───────────────────────────────────── */

const SLIDE_CX = 9144000
const SLIDE_CY = 6858000
const EMU = 914400 // 1 inch

/** @param {Record<string, string|Buffer>} [overrides] */
function deck(overrides = {}) {
  const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    + 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
  const slide = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${NS}><p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>

<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="457200" y="228600"/><a:ext cx="8229600" cy="1143000"/></a:xfrm></p:spPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>第三章 牛顿运动定律</a:t></a:r></a:p></p:txBody></p:sp>

<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body 2"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="457200" y="1600200"/><a:ext cx="5486400" cy="3200400"/></a:xfrm></p:spPr>
<p:txBody><a:bodyPr/>
<a:p><a:pPr lvl="0"/><a:r><a:rPr sz="1200"/><a:t>一级：惯性</a:t></a:r></a:p>
<a:p><a:pPr lvl="1"/><a:r><a:rPr sz="1200"/><a:t>二级：质量</a:t></a:r></a:p>
<a:p><a:pPr lvl="2"/><a:r><a:rPr sz="1200"/><a:t>三级：加速度</a:t></a:r></a:p>
</p:txBody></p:sp>

<p:sp><p:nvSpPr><p:cNvPr id="4" name="Side note"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="6400800" y="1600200"/><a:ext cx="2286000" cy="640800"/></a:xfrm></p:spPr>
<p:txBody><a:bodyPr/><a:p><a:r><a:t>没有字号的旁注</a:t></a:r></a:p></p:txBody></p:sp>

<p:sp><p:nvSpPr><p:cNvPr id="5" name="No transform"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>缺 xfrm 的框</a:t></a:r></a:p></p:txBody></p:sp>

<p:pic><p:nvPicPr><p:cNvPr id="6" name="Picture 5"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
<p:blipFill><a:blip r:embed="rId2"/></p:blipFill>
<p:spPr><a:xfrm><a:off x="4572000" y="4572000"/><a:ext cx="1828800" cy="1371600"/></a:xfrm></p:spPr></p:pic>
</p:spTree></p:cSld></p:sld>`

  return zipOf({
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation ${NS}><p:sldSz cx="${SLIDE_CX}" cy="${SLIDE_CY}"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="slide" Target="slides/slide1.xml"/>
</Relationships>`,
    'ppt/slides/slide1.xml': slide,
    'ppt/slides/_rels/slide1.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId2" Type="image" Target="../media/image1.png"/>
</Relationships>`,
    // 1×1 PNG，够让 zip 里有这个 part。
    'ppt/media/image1.png': Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
    ...overrides,
  })
}

/* ── 断言 ─────────────────────────────────────────────────────────── */

test('slide size comes from p:sldSz, in EMU', () => {
  const result = extractPptx(deck())
  assert.deepEqual(result.slideSize, { cx: SLIDE_CX, cy: SLIDE_CY })
  const page = result.pages[0]
  assert.equal(page.size.cx, SLIDE_CX)
  assert.equal(page.size.cy, SLIDE_CY)
  assert.ok(Math.abs(page.size.aspect - SLIDE_CX / SLIDE_CY) < 1e-9)
  assert.equal(readSlideSize('<p:presentation><p:sldSz cx="1" cy="0"/></p:presentation>'), null, '零高要当没有')
  assert.equal(readSlideSize('<p:presentation/>'), null)
})

test('every shape keeps its box as a fraction of the slide (never pixels)', () => {
  const page = extractPptx(deck()).pages[0]
  const byName = (text) => page.shapes.find((shape) => shape.paragraphs.some((para) => para.text.includes(text)))
  const title = byName('牛顿运动定律')
  assert.deepEqual(shapeBox(title), {
    x: 457200 / SLIDE_CX,
    y: 228600 / SLIDE_CY,
    w: 8229600 / SLIDE_CX,
    h: 1143000 / SLIDE_CY,
    approx: false,
  })
  const side = byName('旁注')
  assert.deepEqual(shapeBox(side), {
    x: 6400800 / SLIDE_CX,
    y: 1600200 / SLIDE_CY,
    w: 2286000 / SLIDE_CX,
    h: 640800 / SLIDE_CY,
    approx: false,
  })
  // 比例，不是像素：所有值都在 0–1。
  for (const shape of page.shapes) {
    for (const key of ['x', 'y', 'w', 'h']) {
      const value = shape.box[key]
      assert.ok(value >= 0 && value <= 1, `${key} 必须是 0–1 的比例，实际 ${value}`)
    }
  }
  // 两个文本框真的不在同一个位置（否则「按版式还原」没意义）。
  assert.notEqual(title.box.x, side.box.x)
  assert.notEqual(title.box.w, side.box.w)
})

test('runs keep their font size and bold flag; missing size falls back', () => {
  const page = extractPptx(deck()).pages[0]
  const title = page.shapes.find((shape) => shape.role === 'title')
  assert.equal(title.paragraphs[0].runs[0].sizePt, 24)
  assert.equal(title.paragraphs[0].runs[0].bold, true)
  assert.equal(title.paragraphs[0].runs[0].sizeDefaulted, false)

  const body = page.shapes.find((shape) => shape.role === 'body')
  assert.equal(body.paragraphs[0].runs[0].sizePt, 12)

  // 没有 a:rPr@sz 的 run：按正文 18pt 回落，并且说得出来（sizeDefaulted）。
  const side = page.shapes.find((shape) => shape.paragraphs.some((para) => para.text.includes('旁注')))
  assert.equal(side.paragraphs[0].runs[0].sizePt, DEFAULT_FONT_PT)
  assert.equal(side.paragraphs[0].runs[0].sizeDefaulted, true)
})

test('paragraph outline level is kept: 三级缩进读成 1 / 2 / 3', () => {
  const page = extractPptx(deck()).pages[0]
  const body = page.shapes.find((shape) => shape.role === 'body')
  assert.deepEqual(body.paragraphs.map((para) => para.level), [1, 2, 3])
  assert.deepEqual(body.paragraphs.map((para) => para.text), ['一级：惯性', '二级：质量', '三级：加速度'])
})

test('a picture keeps its box and points at its image part', () => {
  const page = extractPptx(deck()).pages[0]
  const picture = page.shapes.find((shape) => shape.kind === 'picture')
  assert.ok(picture, '必须认出这张图')
  assert.deepEqual(shapeBox(picture), {
    x: 4572000 / SLIDE_CX,
    y: 4572000 / SLIDE_CY,
    w: 1828800 / SLIDE_CX,
    h: 1371600 / SLIDE_CY,
    approx: false,
  })
  assert.deepEqual(picture.image, { blobPath: 'ppt/media/image1.png', rId: 'rId2' })
  // 图片本身也照旧在 `images` 里（下游按 blob 落盘）。
  assert.equal(page.images.length, 1)
  assert.equal(page.images[0].ok, true)
})

test('a shape without a:xfrm is placed at 0,0 full width and says so — it never throws', () => {
  const result = extractPptx(deck())
  const page = result.pages[0]
  const noTransform = page.shapes.find((shape) => shape.paragraphs.some((para) => para.text.includes('缺 xfrm')))
  assert.deepEqual(shapeBox(noTransform), { x: 0, y: 0, w: 1, h: 0, approx: true })
  assert.equal(result.warnings.filter((line) => line.includes('a:xfrm')).length, 1, '一页只提醒一次')
})

test('the plain text is untouched — search and note-making still read it', () => {
  const result = extractPptx(deck())
  const page = result.pages[0]
  for (const needle of ['第三章 牛顿运动定律', '一级：惯性', '二级：质量', '三级：加速度', '缺 xfrm 的框']) {
    assert.ok(page.text.includes(needle), `page.text 少了「${needle}」`)
  }
  // `chars` 是抽取层自己的计数口径（不是 text.length），这里只要求它非零。
  assert.ok(page.chars > 0, 'chars 不该是 0')
})

test('an older cache shape (text only, no geometry) is still readable', () => {
  // 旧缓存里只有 { index, name, text, chars, placeholders, images }；前端拿不到
  // shapes/size 时必须能退回纯文本，而不是崩。这里断言「缺失」是可判的。
  const legacyPage = { index: 1, name: '旧页', text: '只有文字', chars: 4, placeholders: {}, images: [] }
  assert.equal(legacyPage.shapes, undefined)
  assert.equal(legacyPage.size, undefined)
  // 新解析出来的页一定有这两个字段，缺的只可能是旧缓存。
  const page = extractPptx(deck()).pages[0]
  assert.ok(Array.isArray(page.shapes))
  assert.equal(typeof page.size.aspect, 'number')
})

/** @param {any} shape */
function shapeBox(shape) {
  return { x: shape.box.x, y: shape.box.y, w: shape.box.w, h: shape.box.h, approx: shape.box.approx }
}
