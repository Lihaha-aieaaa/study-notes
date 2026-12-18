/**
 * Test helper: build a `.pptx` and an `.epub` from plain strings.
 *
 * Both are real archives: the PPTX has a presentation part, relationship parts
 * and slides; the EPUB has the OCF `mimetype`, a container, an OPF package and
 * spine documents. Two things are deliberately "unhelpful", because that is
 * what the extractor has to get right:
 *
 *  - the PPTX lists its slides **out of numeric order** (`rId2` before `rId1`),
 *    so reading `slide1.xml` first would be wrong;
 *  - the EPUB spine lists chapter 2 **before** chapter 1 for the same reason.
 *
 * @module study-notes/test-support/office-fixture
 */

import { tinyPng } from './pdf-fixture.js'
import { buildZip } from './zip-writer.js'

const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/**
 * A three-part PPTX: slide 2 first in the deck, slide 1 with a formula + picture.
 *
 * @returns {Buffer}
 */
export function buildFixturePptx() {
  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="${OFFICE_REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
    <p:sldId id="257" r:id="rId1"/>
  </p:sldIdLst>
</p:presentation>`

  const presentationRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${REL_NS}">
  <Relationship Id="rId1" Type="${OFFICE_REL}/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="${OFFICE_REL}/slide" Target="slides/slide2.xml"/>
</Relationships>`

  const slide1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="${OFFICE_REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
  xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"
  xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main">
  <p:cSld><p:spTree>
    <p:sp><p:txBody>
      <a:p><a:r><a:t>勾股定理</a:t></a:r></a:p>
      <a:p><a:r><a:t>斜边的平方等于两直角边平方之和：</a:t></a:r>
        <a14:m><m:oMath><m:r><m:t>a^2+b^2=c^2</m:t></m:r></m:oMath></a14:m>
      </a:p>
      <a:p><a:r><a:t>如</a:t></a:r></a:p>
    </p:txBody></p:sp>
    <p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic>
    <p:sp><p:txBody><a:p><a:r><a:t>图：直角三角形</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`

  const slide1Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="${REL_NS}">
  <Relationship Id="rId2" Type="${OFFICE_REL}/image" Target="../media/image1.png"/>
</Relationships>`

  const slide2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:r="${OFFICE_REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:txBody><a:p><a:r><a:t>第一章 三角形</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`

  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
  xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>几何讲义</dc:title>
</cp:coreProperties>`

  return buildZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    { name: 'ppt/presentation.xml', data: presentation },
    { name: 'ppt/_rels/presentation.xml.rels', data: presentationRels },
    { name: 'ppt/slides/slide1.xml', data: slide1 },
    { name: 'ppt/slides/slide2.xml', data: slide2 },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: slide1Rels },
    { name: 'ppt/media/image1.png', data: tinyPng() },
    { name: 'docProps/core.xml', data: core },
  ])
}

/**
 * An EPUB whose spine puts chapter 2 before chapter 1.
 *
 * @returns {Buffer}
 */
export function buildFixtureEpub() {
  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`

  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>代数初步</dc:title>
    <dc:creator>教材编写组</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:identifier id="bookid">urn:uuid:test-0001</dc:identifier>
  </metadata>
  <manifest>
    <item id="ch1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="fig1" href="images/fig1.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="ch2"/>
    <itemref idref="ch1"/>
    <itemref idref="nav" linear="no"/>
  </spine>
</package>`

  const chapter1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:m="http://www.w3.org/1998/Math/MathML">
<head><title>第一章 一元一次方程</title></head>
<body>
  <h1>第一章 一元一次方程</h1>
  <p>只含有一个未知数，并且未知数的次数是 1 的方程，叫做一元一次方程。</p>
  <p>一般的解法可以写成：</p>
  <m:math display="block"><m:mi>x</m:mi><m:mo>=</m:mo><m:mfrac><m:mi>b</m:mi><m:mi>a</m:mi></m:mfrac></m:math>
  <p>下面的图说明了移项的道理。<img src="images/fig1.png" alt="移项示意"/></p>
  <p>注意：分母不能为 0。</p>
</body></html>`

  const chapter2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>第二章 代数式</title></head>
<body>
  <h1>第二章 代数式</h1>
  <p>用运算符号把数和表示数的字母连接起来的式子，叫做代数式。</p>
</body></html>`

  const nav = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>目录</title></head>
<body><nav><ol><li>第一章</li><li>第二章</li></ol></nav></body></html>`

  return buildZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/chapter1.xhtml', data: chapter1 },
    { name: 'OEBPS/chapter2.xhtml', data: chapter2 },
    { name: 'OEBPS/nav.xhtml', data: nav },
    { name: 'OEBPS/images/fig1.png', data: tinyPng() },
  ])
}
