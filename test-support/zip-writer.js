/**
 * Test helper: build a ZIP archive in memory.
 *
 * The ingest tests need real `.pptx` / `.epub` archives, and a repository
 * should not carry opaque binary fixtures you cannot review. So the fixtures
 * are *built* from plain strings at test time — the archive is a genuine zip
 * (local headers, central directory, CRC-32, deflate or stored) that any
 * unpacker accepts.
 *
 * @module study-notes/test-support/zip-writer
 */

import zlib from 'node:zlib'

import { crc32 } from '../src/ingest/pdf/png.js'

/**
 * @typedef {object} ZipEntryInput
 * @property {string} name POSIX path inside the archive.
 * @property {string|Buffer} data
 * @property {boolean} [store] Write without compression (`mimetype` in an EPUB
 *   must be stored, per the OCF spec).
 */

/**
 * Build a ZIP archive.
 *
 * @param {ZipEntryInput[]} entries
 * @returns {Buffer}
 */
export function buildZip(entries) {
  const locals = []
  const central = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8')
    const deflated = entry.store === true ? raw : zlib.deflateRawSync(raw)
    const method = entry.store === true ? 0 : 8
    const checksum = crc32(raw)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x0800, 6) // UTF-8 name flag
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10) // time
    local.writeUInt16LE(0, 12) // date
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(deflated.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28) // extra length
    locals.push(local, nameBytes, deflated)

    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE(20, 4) // version made by
    record.writeUInt16LE(20, 6) // version needed
    record.writeUInt16LE(0x0800, 8)
    record.writeUInt16LE(method, 10)
    record.writeUInt16LE(0, 12)
    record.writeUInt16LE(0, 14)
    record.writeUInt32LE(checksum, 16)
    record.writeUInt32LE(deflated.length, 20)
    record.writeUInt32LE(raw.length, 24)
    record.writeUInt16LE(nameBytes.length, 28)
    record.writeUInt16LE(0, 30) // extra
    record.writeUInt16LE(0, 32) // comment
    record.writeUInt16LE(0, 34) // disk
    record.writeUInt16LE(0, 36) // internal attributes
    record.writeUInt32LE(0, 38) // external attributes
    record.writeUInt32LE(offset, 42)
    central.push(record, nameBytes)

    offset += local.length + nameBytes.length + deflated.length
  }

  const centralBuffer = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBuffer.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, centralBuffer, end])
}
