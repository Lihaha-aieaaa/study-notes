// PDF.js 4.10's normal browser loader only streams and uses ranges on HTTP(S).
// Its public range transport also works on the DSH desktop's same-origin URL.
const PDF_RANGE_CHUNK = 65536 // PDF.js default rangeChunkSize
const PDF_WHOLE_READ_MAX_BYTES = 8 * 1024 * 1024 // Bounded desktop read, see README PDF measurements.

export async function loadPdfSource(pdfjs, url, { signal, onRangeError, fetch: fetchBytes = globalThis.fetch }) {
  const first = await fetchBytes(url, { headers: { Range: `bytes=0-${PDF_RANGE_CHUNK - 1}` }, cache: 'no-store', signal })
  if (first.status === 200) return { data: new Uint8Array(await first.arrayBuffer()) }
  if (first.status !== 206) throw new Error(`PDF 读取失败（HTTP ${first.status}）`)

  const etag = first.headers.get('etag')
  const contentRange = first.headers.get('content-range')
  const match = /^bytes 0-(\d+)\/(\d+)$/.exec(contentRange ?? '')
  const length = Number(match?.[2])
  const prefixLength = Math.min(length, PDF_RANGE_CHUNK)
  if (!Number.isSafeInteger(length) || length <= 0 || Number(match?.[1]) !== prefixLength - 1 ||
      !/^"[^"]+"$/.test(etag ?? '')) {
    // An older Host or proxy may not provide a version for safe partial reads.
    await first.body?.cancel()
    return { url }
  }
  const initial = new Uint8Array(await first.arrayBuffer())
  if (initial.byteLength !== prefixLength) throw new Error('PDF 首段长度不完整')
  if (prefixLength === length) return { data: initial }

  const readRange = async (begin, end) => {
    const reply = await fetchBytes(url, {
      headers: { Range: `bytes=${begin}-${end - 1}`, 'If-Range': etag }, cache: 'no-store', signal,
    })
    if (reply.status !== 206 || reply.headers.get('etag') !== etag ||
        reply.headers.get('content-range') !== `bytes ${begin}-${end - 1}/${length}`) {
      await reply.body?.cancel()
      throw new Error('PDF 文件已变更或分段读取失败，请重试')
    }
    const data = new Uint8Array(await reply.arrayBuffer())
    if (data.byteLength !== end - begin) throw new Error('PDF 分段长度不完整，请重试')
    signal.throwIfAborted()
    return data
  }

  // Read one validated body so the worker can take ownership of its buffer.
  if (length <= PDF_WHOLE_READ_MAX_BYTES) return { data: await readRange(0, length) }

  const range = new pdfjs.PDFDataRangeTransport(length, initial)
  range.requestDataRange = async (begin, end) => {
    try {
      const data = await readRange(begin, end)
      if (!signal.aborted) range.onDataRange(begin, data)
    } catch (failure) {
      // PDFDataRangeTransport has no error channel. The reader owns teardown
      // and exposes the normal retry, so the worker cannot wait forever here.
      if (!signal.aborted) onRangeError(failure)
    }
  }
  return { range, rangeChunkSize: PDF_RANGE_CHUNK, disableStream: true, disableAutoFetch: true }
}
