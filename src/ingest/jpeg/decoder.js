/**
 * Pure-JS baseline JPEG decoder — built for one job: **making 4-component
 * (CMYK / YCCK) JPEGs visible in a browser**.
 *
 * ## Why this exists
 *
 * Textbook PDFs embed figures as `DCTDecode` streams. Handing those bytes
 * straight to `<img src>` works for 1- and 3-component JPEGs, but a 4-component
 * Adobe JPEG (APP14, `transform=2` = YCCK/CMYK) is decoded by browsers as a
 * near-black rectangle: the bytes are *inverted* CMYK, and no browser un-inverts
 * them. Measured on 人教五•四学制数学八年级下册: 73 of 74 figures were 4-component,
 * and all 73 showed up black in a real browser while the one grayscale figure
 * was fine. The asset route, the Content-Type and the `<img>` load event were
 * all correct — the fault was in the bytes we chose to serve.
 *
 * So the ingest layer decodes those JPEGs itself and re-encodes RGB PNG (the
 * existing `png.js` writer). No native module, no new dependency.
 *
 * ## Scope
 *
 * - **Supported**: baseline sequential (`SOF0`/`SOF1`) Huffman JPEG, 8-bit
 *   precision, arbitrary component counts (1 = gray, 3 = YCbCr or RGB,
 *   4 = YCCK/CMYK), chroma subsampling, restart intervals, Adobe APP14.
 * - **Not supported** (reported, never guessed): progressive (`SOF2`),
 *   arithmetic coding (`SOF9`/`SOF10`), 12-bit precision, lossless. The caller
 *   turns those into `[图]` plus a reason instead of a black rectangle.
 * - Chroma is upsampled by **replication**, not libjpeg's fancy triangle
 *   filter; that keeps the code small and the result is visually identical at
 *   figure scale (validated against Pillow's decode, see the tests).
 *
 * @module study-notes/ingest/jpeg
 */

/** Zig-zag scan order (JPEG spec, figure A.6). */
const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
])

/** Thrown for anything this decoder refuses; the caller degrades to `[图]`. */
export class JpegError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   */
  constructor(message, code = 'jpeg-error') {
    super(message)
    this.name = 'JpegError'
    this.code = code
  }
}

/**
 * Cheap header inspection: how many components, which variant, Adobe transform.
 *
 * Used to decide **before** decoding whether the bytes are browser-safe, and by
 * the tests to assert the fixture really is the 4-component shape.
 *
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number, components: number, precision: number,
 *             progressive: boolean, arithmetic: boolean, adobeTransform: number|null,
 *             componentIds: number[], sampling: {h: number, v: number}[], quantTables: number[] }}
 */
export function inspectJpeg(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new JpegError('not a JPEG: missing SOI marker', 'not-a-jpeg')
  }
  let i = 2
  let frame = null
  let adobeTransform = null
  let progressive = false
  let arithmetic = false
  while (i < buffer.length - 1) {
    if (buffer[i] !== 0xff) {
      i += 1
      continue
    }
    const marker = buffer[i + 1]
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    if (i + 4 > buffer.length) break
    const length = buffer.readUInt16BE(i + 2)
    const payload = i + 4
    if (marker === 0xee) {
      // APP14: "Adobe" + version(2) + flags0(2) + flags1(2) + transform(1)
      const signature = buffer.subarray(payload, payload + 5).toString('latin1')
      if (signature === 'Adobe' && payload + 11 < buffer.length) adobeTransform = buffer[payload + 11]
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc9 || marker === 0xca) {
      progressive = marker === 0xc2 || marker === 0xca
      arithmetic = marker === 0xc9 || marker === 0xca
      const height = buffer.readUInt16BE(payload + 1)
      const width = buffer.readUInt16BE(payload + 3)
      const components = buffer[payload + 5]
      const sampling = []
      const componentIds = []
      const quantTables = []
      for (let c = 0; c < components; c += 1) {
        const at = payload + 6 + c * 3
        if (at + 2 >= buffer.length) break
        componentIds.push(buffer[at])
        sampling.push({ h: buffer[at + 1] >> 4, v: buffer[at + 1] & 0x0f })
        quantTables.push(buffer[at + 2])
      }
      frame = { width, height, components, precision: buffer[payload], componentIds, sampling, quantTables }
    } else if (marker === 0xda) {
      break
    }
    i += 2 + length
  }
  if (frame === null) throw new JpegError('no SOF marker found', 'no-frame')
  return { ...frame, progressive, arithmetic, adobeTransform }
}

/** One Huffman table, decoded through (length, code) -> symbol. */
class HuffmanTable {
  /**
   * @param {Uint8Array} counts 16 code counts (1..16 bits).
   * @param {Uint8Array} symbols Symbol values in code order.
   */
  constructor(counts, symbols) {
    this.lookup = new Map()
    let code = 0
    let symbolIndex = 0
    for (let length = 1; length <= 16; length += 1) {
      for (let n = 0; n < counts[length - 1]; n += 1) {
        this.lookup.set((length << 16) | code, symbols[symbolIndex])
        symbolIndex += 1
        code += 1
      }
      code <<= 1
    }
  }
}

/** Bit reader over one destuffed scan segment. */
class BitReader {
  /**
   * @param {Uint8Array} data
   */
  constructor(data) {
    this.data = data
    this.pos = 0
    this.buffer = 0
    this.bits = 0
  }

  /**
   * @param {number} count 1-16 bits
   * @returns {number}
   */
  read(count) {
    while (this.bits < count) {
      if (this.pos >= this.data.length) throw new JpegError('scan data ended early', 'truncated')
      this.buffer = (this.buffer << 8) | this.data[this.pos]
      this.pos += 1
      this.bits += 8
    }
    const shift = this.bits - count
    const value = (this.buffer >>> shift) & ((1 << count) - 1)
    this.bits = shift
    this.buffer &= (1 << shift) - 1
    return value
  }

  /** @returns {number} */
  readBit() {
    return this.read(1)
  }

  /** Huffman: walk one bit at a time through the (length, code) table. */
  decode(table) {
    let code = 0
    for (let length = 1; length <= 16; length += 1) {
      code = (code << 1) | this.readBit()
      const symbol = table.lookup.get((length << 16) | code)
      if (symbol !== undefined) return symbol
    }
    throw new JpegError('invalid Huffman code', 'bad-huffman')
  }
}

/** 8x8 float IDCT, rows then columns (dequantisation folded in by the caller). */
const IDCT_COS = (() => {
  const table = new Float64Array(64)
  for (let u = 0; u < 8; u += 1) {
    for (let x2 = 0; x2 < 8; x2 += 1) table[u * 8 + x2] = Math.cos(((2 * x2 + 1) * u * Math.PI) / 16)
  }
  return table
})()

/**
 * Inverse DCT of one dequantised 8x8 block into `out` at `offset`, clamped to
 * 0-255 after the +128 level shift.
 *
 * @param {Float32Array|Float64Array} block 64 coefficients in natural order.
 * @param {Uint8Array} out Destination plane.
 * @param {number} stride Plane row stride in bytes.
 * @param {number} offset Byte offset of the block's top-left pixel.
 * @returns {void}
 */
function idctBlock(block, out, stride, offset) {
  const temp = new Float64Array(64)
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      let sum = 0
      for (let u = 0; u < 8; u += 1) sum += (u === 0 ? Math.SQRT1_2 : 1) * block[y * 8 + u] * IDCT_COS[u * 8 + x]
      temp[y * 8 + x] = sum / 2
    }
  }
  for (let x = 0; x < 8; x += 1) {
    for (let y = 0; y < 8; y += 1) {
      let sum = 0
      for (let v = 0; v < 8; v += 1) sum += (v === 0 ? Math.SQRT1_2 : 1) * temp[v * 8 + x] * IDCT_COS[v * 8 + y]
      const value = Math.round(sum / 2 + 128)
      out[offset + y * stride + x] = value < 0 ? 0 : value > 255 ? 255 : value
    }
  }
}

/**
 * Split the entropy-coded scan into segments at restart markers, removing the
 * `0xFF 0x00` byte stuffing.
 *
 * Doing this once up front means the bit reader never has to think about
 * markers, and restart handling becomes "advance to the next segment".
 *
 * @param {Buffer} buffer
 * @param {number} start First byte after the SOS header.
 * @returns {{ segments: Uint8Array[], end: number }}
 */
function splitScan(buffer, start) {
  const segments = []
  let current = []
  let i = start
  while (i < buffer.length - 1) {
    const byte = buffer[i]
    if (byte !== 0xff) {
      current.push(byte)
      i += 1
      continue
    }
    const next = buffer[i + 1]
    if (next === 0x00) {
      current.push(0xff)
      i += 2
      continue
    }
    if (next >= 0xd0 && next <= 0xd7) {
      segments.push(Uint8Array.from(current))
      current = []
      i += 2
      continue
    }
    break // any other marker ends the scan
  }
  segments.push(Uint8Array.from(current))
  return { segments, end: i }
}

/**
 * Decode a baseline JPEG to 8-bit samples.
 *
 * @param {Buffer} buffer
 * @returns {{ width: number, height: number, channels: 1|3, data: Uint8Array,
 *             components: number, adobeTransform: number|null }}
 */
export function decodeJpeg(buffer) {
  const info = inspectJpeg(buffer)
  if (info.progressive) throw new JpegError('progressive JPEG is not supported', 'progressive')
  if (info.arithmetic) throw new JpegError('arithmetic-coded JPEG is not supported', 'arithmetic')
  if (info.precision !== 8) throw new JpegError(`unsupported sample precision ${info.precision}`, 'precision')
  if (info.width <= 0 || info.height <= 0) throw new JpegError('zero image dimensions', 'geometry')

  const quant = new Map()
  const huffmanDc = new Map()
  const huffmanAc = new Map()
  let restartInterval = 0
  let scanComponents = []
  let scanStart = -1

  let i = 2
  while (i < buffer.length - 1) {
    if (buffer[i] !== 0xff) {
      i += 1
      continue
    }
    const marker = buffer[i + 1]
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    if (i + 4 > buffer.length) break
    const length = buffer.readUInt16BE(i + 2)
    const payload = i + 4
    if (marker === 0xdb) {
      let p = payload
      while (p < payload + length - 2) {
        const pq = buffer[p] >> 4
        const tq = buffer[p] & 0x0f
        p += 1
        const table = new Float32Array(64)
        for (let k = 0; k < 64; k += 1) {
          table[ZIGZAG[k]] = pq === 0 ? buffer[p] : buffer.readUInt16BE(p)
          p += pq === 0 ? 1 : 2
        }
        quant.set(tq, table)
      }
    } else if (marker === 0xc4) {
      let p = payload
      while (p < payload + length - 2) {
        const tc = buffer[p] >> 4
        const th = buffer[p] & 0x0f
        p += 1
        const counts = buffer.subarray(p, p + 16)
        p += 16
        let total = 0
        for (let n = 0; n < 16; n += 1) total += counts[n]
        const symbols = buffer.subarray(p, p + total)
        p += total
        ;(tc === 0 ? huffmanDc : huffmanAc).set(th, new HuffmanTable(counts, symbols))
      }
    } else if (marker === 0xdd) {
      restartInterval = buffer.readUInt16BE(payload)
    } else if (marker === 0xda) {
      const count = buffer[payload]
      scanComponents = []
      for (let c = 0; c < count; c += 1) {
        const at = payload + 1 + c * 2
        scanComponents.push({
          id: buffer[at],
          dc: buffer[at + 1] >> 4,
          ac: buffer[at + 1] & 0x0f,
        })
      }
      // Baseline: Ss=0, Se=63, Ah/Al=0. Anything else means progressive residue.
      const ss = buffer[payload + 1 + count * 2]
      if (ss !== 0) throw new JpegError('only baseline (Ss=0) scans are supported', 'baseline-only')
      scanStart = i + 2 + length
      break
    }
    i += 2 + length
  }
  if (scanStart < 0) throw new JpegError('no scan (SOS) marker found', 'no-scan')

  const { segments } = splitScan(buffer, scanStart)
  const maxH = Math.max(...info.sampling.map((s) => s.h))
  const maxV = Math.max(...info.sampling.map((s) => s.v))
  const mcusX = Math.ceil(info.width / (8 * maxH))
  const mcusY = Math.ceil(info.height / (8 * maxV))

  const planes = []
  for (let c = 0; c < info.components; c += 1) {
    const blocksX = mcusX * info.sampling[c].h
    const blocksY = mcusY * info.sampling[c].v
    planes.push({
      data: new Uint8Array(blocksX * 8 * blocksY * 8),
      stride: blocksX * 8,
      blocksX,
      blocksY,
      h: info.sampling[c].h,
      v: info.sampling[c].v,
      dc: 0,
      table: new Float64Array(64),
    })
  }

  let segment = 0
  let reader = new BitReader(segments[segment] ?? new Uint8Array(0))
  let mcu = 0
  for (let my = 0; my < mcusY; my += 1) {
    for (let mx = 0; mx < mcusX; mx += 1) {
      if (restartInterval > 0 && mcu > 0 && mcu % restartInterval === 0) {
        segment += 1
        reader = new BitReader(segments[segment] ?? new Uint8Array(0))
        for (const plane of planes) plane.dc = 0
      }
      for (const scan of scanComponents) {
        const index = info.componentIds.indexOf(scan.id)
        if (index < 0) throw new JpegError(`scan references unknown component ${scan.id}`, 'bad-scan')
        const plane = planes[index]
        // Each component names its own quantisation table (Tq in the SOF);
        // using table 0 for all four decodes to noise.
        const quantTable = quant.get(info.quantTables[index])
        const dcTable = huffmanDc.get(scan.dc)
        const acTable = huffmanAc.get(scan.ac)
        if (!quantTable) throw new JpegError(`missing quantisation table ${info.quantTables[index]}`, 'missing-table')
        if (!dcTable || !acTable) throw new JpegError('missing Huffman table', 'missing-table')
        for (let by = 0; by < plane.v; by += 1) {
          for (let bx = 0; bx < plane.h; bx += 1) {
            decodeBlock(reader, plane, quantTable, dcTable, acTable)
            const blockX = (mx * plane.h + bx) * 8
            const blockY = (my * plane.v + by) * 8
            idctBlock(plane.table, plane.data, plane.stride, blockY * plane.stride + blockX)
          }
        }
      }
      mcu += 1
    }
  }

  return toRgb(info, planes, maxH, maxV)
}

/**
 * Decode one block's coefficients into `plane.table` (natural order, dequantised)
 * and update the DC predictor.
 *
 * @param {BitReader} reader
 * @param {{ table: Float64Array, dc: number }} plane
 * @param {Float32Array} quantTable
 * @param {HuffmanTable} dcTable
 * @param {HuffmanTable} acTable
 * @returns {void}
 */
function decodeBlock(reader, plane, quantTable, dcTable, acTable) {
  plane.table.fill(0)
  const dcLength = reader.decode(dcTable)
  let diff = 0
  if (dcLength > 0) {
    const bits = reader.read(dcLength)
    diff = bits >= 1 << (dcLength - 1) ? bits : bits - (1 << dcLength) + 1
  }
  plane.dc += diff
  plane.table[0] = plane.dc * quantTable[0]

  for (let k = 1; k < 64; k += 1) {
    const rs = reader.decode(acTable)
    const run = rs >> 4
    const size = rs & 0x0f
    if (size === 0) {
      if (run === 15) {
        k += 15 // ZRL: sixteen zeroes
        continue
      }
      break // EOB
    }
    k += run
    if (k > 63) break
    const bits = reader.read(size)
    const value = bits >= 1 << (size - 1) ? bits : bits - (1 << size) + 1
    plane.table[ZIGZAG[k]] = value * quantTable[ZIGZAG[k]]
  }
}

/**
 * Adobe `transform=0` on a 3-component file means the samples are RGB, not YCbCr.
 *
 * (Measured: a Pillow-written RGB JPEG carries no APP14 at all; an Adobe RGB one
 * declares `transform=0` and then must not go through YCbCr.)
 *
 * @param {ReturnType<typeof inspectJpeg>} info
 * @returns {boolean}
 */
function isDirectRgb(info) {
  return info.components === 3 && info.adobeTransform === 0
}

/**
 * Upsample every plane to full resolution and convert to 8-bit RGB/gray.
 *
 * Colour handling:
 *  - 1 component: grayscale.
 *  - 3 components: Adobe `transform=0` means the data already is RGB; otherwise
 *    JPEG stores YCbCr (`transform=1` or no APP14).
 *  - 4 components: Adobe `transform=2` is YCCK — YCbCr first, then the **inverted
 *    CMYK** convention (`stored = 255 - real`), which is why browsers show these
 *    as black. `transform=0`/absent is plain CMYK.
 *
 * @param {ReturnType<typeof inspectJpeg>} info
 * @param {any[]} planes
 * @param {number} maxH
 * @param {number} maxV
 * @returns {{ width: number, height: number, channels: 1|3, data: Uint8Array, components: number, adobeTransform: number|null }}
 */
function toRgb(info, planes, maxH, maxV) {
  const { width, height } = info
  const sample = (plane, x, y) => {
    const sx = Math.min(plane.stride - 1, Math.floor((x * plane.h) / maxH))
    const sy = Math.min(plane.blocksY * 8 - 1, Math.floor((y * plane.v) / maxV))
    return plane.data[sy * plane.stride + sx]
  }

  if (planes.length === 1) {
    const data = new Uint8Array(width * height)
    const plane = planes[0]
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) data[y * width + x] = sample(plane, x, y)
    }
    return { width, height, channels: 1, data, components: 1, adobeTransform: info.adobeTransform }
  }

  const data = new Uint8Array(width * height * 3)
  const [p0, p1, p2, p3] = planes
  const fourComponents = planes.length === 4
  const directRgb = isDirectRgb(info)
  const ycck = fourComponents && info.adobeTransform === 2
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r
      let g
      let b
      if (fourComponents && !ycck) {
        // 4-component without YCCK. Adobe writes these **inverted** too (an
        // APP14 marker is the tell), while an APP14-less CMYK JPEG stores plain
        // ink amounts. Measured both ways against Pillow on its own test files:
        // raw 255/255/255/255 is white paper with APP14, black without.
        const invert = info.adobeTransform !== null
        const raw = [sample(p0, x, y), sample(p1, x, y), sample(p2, x, y), sample(p3, x, y)]
        const [c, m, yy2, k] = invert ? raw.map((v) => 255 - v) : raw
        r = 255 - Math.min(255, c + k)
        g = 255 - Math.min(255, m + k)
        b = 255 - Math.min(255, yy2 + k)
      } else {
        let rgb
        if (directRgb) {
          rgb = [sample(p0, x, y), sample(p1, x, y), sample(p2, x, y)]
        } else {
          const yy = sample(p0, x, y)
          const cb = sample(p1, x, y) - 128
          const cr = sample(p2, x, y) - 128
          rgb = [
            yy + 1.402 * cr,
            yy - 0.344136 * cb - 0.714136 * cr,
            yy + 1.772 * cb,
          ]
        }
        if (ycck) {
          // YCCK. The three channels are the *inverted* CMY of the image (that
          // inversion is exactly what makes browsers paint these JPEGs black),
          // while the fourth channel is a plain K: measured on the real book,
          // paper decodes to Y≈255 / Cb≈Cr≈128 / K≈0, i.e. no ink at all.
          //   real ink = 255 - channel   ->  out = 255 - min(255, ink + K)
          //                                    = clamp(channel - K)
          const k = sample(p3, x, y)
          rgb = [rgb[0] - k, rgb[1] - k, rgb[2] - k]
        }
        ;[r, g, b] = rgb
      }
      const at = (y * width + x) * 3
      data[at] = r < 0 ? 0 : r > 255 ? 255 : r
      data[at + 1] = g < 0 ? 0 : g > 255 ? 255 : g
      data[at + 2] = b < 0 ? 0 : b > 255 ? 255 : b
    }
  }
  return { width, height, channels: 3, data, components: info.components, adobeTransform: info.adobeTransform }
}
