/**
 * Minimal ZIP reader.
 *
 * PPTX and EPUB are both "a zip with XML inside", so one reader covers both and
 * nothing has to be installed. It reads the **central directory** (never trusts
 * local headers for sizes, because streaming writers leave them zeroed) and
 * supports the two methods those formats use: 0 (stored) and 8 (deflate).
 *
 * Deliberately unsupported: ZIP64 (>4 GiB archives / >65535 entries), encrypted
 * entries, and any other compression method. Each of those fails with a clear
 * error instead of returning half-decoded bytes.
 *
 * @module study-notes/ingest/zip
 */

import zlib from 'node:zlib'

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50

/** Cap on a single decompressed entry (zip-bomb guard; textbooks are ~100 MB). */
const MAX_ENTRY_BYTES = 256 * 1024 * 1024

const METHOD_STORED = 0
const METHOD_DEFLATE = 8

/** Thrown when the archive cannot be read at all. */
export class ZipError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   */
  constructor(message, code = 'zip-error') {
    super(message)
    this.name = 'ZipError'
    this.code = code
  }
}

/**
 * An open archive. Entries are located once, at `open()`.
 */
export class ZipArchive {
  /**
   * @param {Buffer} buffer
   * @param {Map<string, { name: string, method: number, compressedSize: number, size: number, dataOffset: number }>} entries
   */
  constructor(buffer, entries) {
    this.buffer = buffer
    this.entries = entries
  }

  /**
   * Parse the central directory.
   *
   * @param {Buffer} buffer
   * @returns {ZipArchive}
   */
  static open(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
      throw new ZipError('not a zip archive: too small', 'not-a-zip')
    }
    const eocd = findEocd(buffer)
    if (eocd === -1) throw new ZipError('not a zip archive: no end-of-central-directory record', 'not-a-zip')
    const entryCount = buffer.readUInt16LE(eocd + 10)
    const directorySize = buffer.readUInt32LE(eocd + 12)
    const directoryOffset = buffer.readUInt32LE(eocd + 16)
    if (entryCount === 0xffff || directoryOffset === 0xffffffff) {
      throw new ZipError('ZIP64 archives are not supported', 'zip64')
    }
    if (directoryOffset + directorySize > buffer.length) {
      throw new ZipError('central directory is outside the file', 'truncated')
    }

    const entries = new Map()
    let cursor = directoryOffset
    for (let i = 0; i < entryCount; i += 1) {
      if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
        throw new ZipError('central directory entry is damaged', 'damaged-directory')
      }
      const flags = buffer.readUInt16LE(cursor + 8)
      const method = buffer.readUInt16LE(cursor + 10)
      const compressedSize = buffer.readUInt32LE(cursor + 20)
      const size = buffer.readUInt32LE(cursor + 24)
      const nameLength = buffer.readUInt16LE(cursor + 28)
      const extraLength = buffer.readUInt16LE(cursor + 30)
      const commentLength = buffer.readUInt16LE(cursor + 32)
      const localOffset = buffer.readUInt32LE(cursor + 42)
      const nameBytes = buffer.subarray(cursor + 46, cursor + 46 + nameLength)
      // Bit 11 marks UTF-8 names; everything else is treated as UTF-8 anyway,
      // which is what both formats write in practice.
      const name = nameBytes.toString('utf8')
      const local = buffer.readUInt32LE(localOffset)
      if (local !== LOCAL_SIGNATURE) {
        throw new ZipError(`local header missing for ${name}`, 'damaged-local')
      }
      const localNameLength = buffer.readUInt16LE(localOffset + 26)
      const localExtraLength = buffer.readUInt16LE(localOffset + 28)
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength
      if ((flags & 0x1) === 1) {
        throw new ZipError(`entry ${name} is encrypted`, 'encrypted')
      }
      entries.set(name, { name, method, compressedSize, size, dataOffset })
      cursor += 46 + nameLength + extraLength + commentLength
    }
    return new ZipArchive(buffer, entries)
  }

  /** Every entry name, in central-directory order. */
  get names() {
    return [...this.entries.keys()]
  }

  /**
   * @param {string} name
   * @returns {boolean}
   */
  has(name) {
    return this.entries.has(name)
  }

  /**
   * Decompressed bytes of one entry.
   *
   * @param {string} name
   * @returns {Buffer|null} null when the entry does not exist.
   */
  read(name) {
    const entry = this.entries.get(name)
    if (entry === undefined) return null
    const end = entry.dataOffset + entry.compressedSize
    if (end > this.buffer.length) throw new ZipError(`entry ${name} is truncated`, 'truncated')
    const raw = this.buffer.subarray(entry.dataOffset, end)
    let data
    if (entry.method === METHOD_STORED) {
      data = raw
    } else if (entry.method === METHOD_DEFLATE) {
      try {
        data = zlib.inflateRawSync(raw)
      } catch (error) {
        throw new ZipError(`entry ${name} does not inflate: ${error.message}`, 'inflate')
      }
    } else {
      throw new ZipError(`entry ${name} uses unsupported compression method ${entry.method}`, 'method')
    }
    if (data.length > MAX_ENTRY_BYTES) {
      throw new ZipError(`entry ${name} is larger than the ${MAX_ENTRY_BYTES} byte cap`, 'too-large')
    }
    return data
  }

  /**
   * One entry as text.
   *
   * @param {string} name
   * @param {BufferEncoding} [encoding]
   * @returns {string|null}
   */
  readText(name, encoding = 'utf8') {
    const data = this.read(name)
    return data === null ? null : data.toString(encoding)
  }

  /**
   * Entries whose name matches a pattern, sorted by the numeric run inside the
   * name (so `slide10.xml` lands after `slide9.xml`).
   *
   * @param {RegExp} pattern
   * @returns {string[]}
   */
  matching(pattern) {
    const names = this.names.filter((name) => pattern.test(name))
    return names.sort((a, b) => naturalCompare(a, b))
  }
}

/**
 * Locate the end-of-central-directory record (there may be trailing bytes).
 *
 * @param {Buffer} buffer
 * @returns {number} Offset, or -1.
 */
function findEocd(buffer) {
  const stop = Math.max(0, buffer.length - 66_000)
  for (let offset = buffer.length - 22; offset >= stop; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset
  }
  return -1
}

/**
 * Compare two names treating digit runs as numbers.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function naturalCompare(a, b) {
  const left = a.split(/(\d+)/)
  const right = b.split(/(\d+)/)
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i]
    const y = right[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const nx = Number(x)
    const ny = Number(y)
    if (!Number.isNaN(nx) && !Number.isNaN(ny) && x.trim() !== '' && y.trim() !== '') return nx - ny
    return x < y ? -1 : 1
  }
  return 0
}
