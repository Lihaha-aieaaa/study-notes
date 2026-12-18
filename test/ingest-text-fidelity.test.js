/**
 * Text-fidelity P0 fixes (t18), from the t17 report.
 *
 * Three defects, three guards. Each of these **fails on the implementation that
 * shipped before t18** — that is the point: the numbers in t17 (60561 chars, 480
 * chars/page) were healthy while 7% of the characters were not the ones the book
 * prints, so a guard that only counts characters would have passed throughout.
 *
 * 1. **Math lookalikes.** 方正/Founder math fonts declare their glyphs through a
 *    `ToUnicode` CMap that maps math-italic A/B/C to CJK lookalikes
 *    (`<0042> → <7283> 犃`). Faithful decoding therefore emits `犃犅犆`, which
 *    reads as unrelated Chinese characters on screen.
 * 2. **PUA.** The same CMap maps the figure-number dash to `U+E011`; a browser
 *    has no glyph for it and paints a box (`▮`).
 * 3. **Decoration runs.** A Type1 page-furniture font (`FzBookMaker…`) has no
 *    `ToUnicode`, so the fallback encodes its bytes as ASCII punctuation and
 *    `!"#$%&'()*` lands in the middle of the prose.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

// Namespace import on purpose: on the pre-t18 implementation `MATH_LOOKALIKES`
// and `restoreMathLookalikes` do not exist yet, and a named import would fail
// the whole file at load time instead of showing the three guards failing one
// by one (which is the evidence this task asks for).
import * as fonts from '../src/ingest/pdf/fonts.js'
import { extractPdf } from '../src/ingest/pdf/index.js'
import { buildPdf } from '../test-support/pdf-fixture.js'

/**
 * A one-page PDF whose text runs use the fonts under test.
 *
 * @param {object} options
 * @param {string} options.content Content stream (latin1).
 * @param {{ type0ToUnicode?: [number, string][], includeType1?: boolean }} [options.fonts]
 * @returns {Buffer}
 */
function buildTextPdf({ content, fonts = {} }) {
  const objects = []
  const push = (body) => {
    objects.push(body)
    return objects.length
  }

  const catalog = push('<< /Type /Catalog /Pages 2 0 R >>')
  const pages = push('') // filled below once kids are known
  const contentNumber = push({ dict: '', stream: Buffer.from(content, 'latin1') })
  const resourceBits = []

  let type0Number = null
  if (fonts.type0ToUnicode !== undefined) {
    const cmap = `%!PS-Adobe-3.0 Resource-CMap
/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> def
/CMapName /Test-H def /CMapType 2 def
1 begincodespacerange <0000> <ffff> endcodespacerange
${fonts.type0ToUnicode.length} beginbfrange
${fonts.type0ToUnicode.map(([code, target]) => `<${code.toString(16).padStart(4, '0')}> <${code.toString(16).padStart(4, '0')}> <${[...target].map((ch) => ch.codePointAt(0).toString(16).padStart(4, '0')).join('')}>`).join('\n')}
endbfrange
endcmap CMapName currentdict /CMap defineresource pop end end`
    const cmapNumber = push({ dict: `<< /Length ${cmap.length} >>`, stream: Buffer.from(cmap, 'latin1') })
    const cidNumber = push('<< /Type /Font /Subtype /CIDFontType2 /BaseFont /E-BX9-PK7481a5-Identity-H '
      + '/CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 >>')
    type0Number = push(`<< /Type /Font /Subtype /Type0 /BaseFont /E-BX9-PK7481a5-Identity-H /Encoding /Identity-H `
      + `/DescendantFonts [${cidNumber} 0 R] /ToUnicode ${cmapNumber} 0 R >>`)
    resourceBits.push(`/F1 ${type0Number} 0 R`)
  }

  if (fonts.includeType1 === true) {
    const type1 = push('<< /Type /Font /Subtype /Type1 /BaseFont /FzBookMaker0DlFont00536872325 >>')
    resourceBits.push(`/T1 ${type1} 0 R`)
  }

  const page = push(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] `
    + `/Resources << /Font << ${resourceBits.join(' ')} >> >> /Contents ${contentNumber} 0 R >>`)
  objects[pages - 1] = `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`
  objects[contentNumber - 1].dict = `<< /Length ${objects[contentNumber - 1].stream.length} >>`
  assert.equal(catalog, 1)
  return buildPdf(objects)
}

test('math-font lookalikes are mapped back to the letters the book prints', () => {
  // The CMap the book really contains (t17 §4-A): math-italic A/B/C/D/O and
  // lowercase a/b/c declared as CJK lookalikes.
  const toUnicode = new Map([
    [0x42, '\u7283'], // A
    [0x43, '\u7285'], // B
    [0x44, '\u7286'], // C
    [0x45, '\u7287'], // D
    [0x50, '\u7297'], // O
    [0x62, '\u72aa'], // a
    [0x63, '\u72ab'], // b
    [0x64, '\u72ae'], // c
  ])
  const font = new fonts.PdfFont({
    baseFont: 'E-BX9-PK7481a5-Identity-H',
    toUnicode,
    codeBytes: 2,
    differences: null,
    encoding: 'Identity-H',
  })
  const decoded = font.decode('\u0000\u0042\u0000\u0043\u0000\u0044\u0000\u0045\u0000\u0050\u0000\u0062\u0000\u0063\u0000\u0064')
  assert.equal(decoded.text, 'ABCDOabc')
  assert.equal(decoded.unmapped, 0)

  // The table is exported so it can grow as more fonts are found.
  assert.ok(fonts.MATH_LOOKALIKES instanceof Map)
  assert.equal(fonts.MATH_LOOKALIKES.get(0x7283), 'A')
  assert.equal(fonts.MATH_LOOKALIKES.get(0x72ae), 'c')
  assert.equal(fonts.restoreMathLookalikes('\u7283\u7285'), 'AB')

  // Ordinary Chinese is untouched — the table only names the lookalike band.
  const cjk = new fonts.PdfFont({
    baseFont: 'FZSSK-GBK1-0',
    toUnicode: new Map([[1, '\u56fe'], [2, '\u5f62']]),
    codeBytes: 2,
    differences: null,
    encoding: 'Identity-H',
  })
  assert.equal(cjk.decode('\u0000\u0001\u0000\u0002').text, '\u56fe\u5f62')
})

test('PUA code points become [?] instead of a box the reader cannot explain', () => {
  // `<018a> → <e011>` in the book's math font: the figure-number dash.
  const font = new fonts.PdfFont({
    baseFont: 'E-BX9-PK7481a5-Identity-H',
    toUnicode: new Map([[0x018a, '\ue011']]),
    codeBytes: 2,
    differences: null,
    encoding: 'Identity-H',
  })
  const decoded = font.decode('\u0001\u008a')
  assert.equal(decoded.text, '')
  assert.equal(decoded.pua, 1)

  // And through the whole page pipeline: the placeholder is there, the raw PUA
  // is not, so nothing reaches the browser as a tofu box.
  const pdf = buildTextPdf({
    content: 'BT /F1 12 Tf 50 700 Td <018a018a> Tj ET',
    fonts: { type0ToUnicode: [[0x018a, '\ue011']] },
  })
  const page = extractPdf(pdf).pages[0]
  assert.equal(page.text.includes('\ue011'), false, `raw PUA leaked into the text: ${JSON.stringify(page.text)}`)
  assert.match(page.text, /\[\?\]/)
  assert.equal(page.placeholders.unmapped, 1)
})

test('decoration-font punctuation runs are dropped, real punctuation stays', () => {
  const pdf = buildTextPdf({
    content: [
      // The page-furniture run: Type1 font, no ToUnicode, bytes 0x21-0x2A.
      'BT /T1 9 Tf 50 800 Td (!"#$%&\'()*) Tj ET',
      // A real maths run in the same font: digits keep it.
      'BT /T1 9 Tf 50 700 Td ((2.4-0.5)) Tj ET',
      // A single full-width comma: one character, not a run.
      'BT /T1 9 Tf 50 600 Td (,) Tj ET',
    ].join('\n'),
    fonts: { includeType1: true },
  })
  const page = extractPdf(pdf).pages[0]
  assert.equal(page.text.includes('!"#$%&\'()*'), false, `decoration run survived: ${JSON.stringify(page.text)}`)
  assert.match(page.text, /\(2\.4-0\.5\)/, 'a real maths run was dropped')
  assert.equal(page.droppedDecorations, 1)
})

test('control characters are downgraded to [?] like PUA, never carried into the text', () => {
  // The book's CJK fonts declare a few glyphs as control code points (U+0013,
  // U+0005, U+0010 …). They are not prose: a reader cannot see them, they poison
  // every note and every prompt built from the page, and nothing in the UI can
  // reveal them. Same treatment as PUA — out of the text, one `[?]` in place.
  const font = new fonts.PdfFont({
    baseFont: 'FZSSK-GBK1-0',
    toUnicode: new Map([
      [1, '\u0013'],
      [2, '\u0005'],
      [3, '\u007f'],
      [4, '\u0092'], // C1 control
      [5, '\u56fe'], // a real character that must survive
    ]),
    codeBytes: 2,
    differences: null,
    encoding: 'Identity-H',
  })
  const decoded = font.decode('\u0000\u0001\u0000\u0002\u0000\u0003\u0000\u0004\u0000\u0005')
  assert.equal(decoded.text, '\u56fe')
  assert.equal(decoded.control, 4)
  assert.equal(decoded.pua, 0)

  // End to end: no control character reaches the page text, and one `[?]` marks
  // the spot.
  const pdf = buildTextPdf({
    content: 'BT /F1 12 Tf 50 700 Td <0001000500060006> Tj ET',
    fonts: {
      type0ToUnicode: [
        [0x0001, '\u0013'],
        [0x0006, '\u56fe'],
      ],
    },
  })
  const page = extractPdf(pdf).pages[0]
  assert.equal(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(page.text), false, `control character leaked: ${JSON.stringify(page.text)}`)
  assert.match(page.text, /\[\?\]/)
  assert.equal(page.text.includes('\u56fe'), true)
})
