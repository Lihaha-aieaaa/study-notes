import assert from 'node:assert/strict'
import test from 'node:test'

import { loadPdfSource } from '../web/pdf-source.js'

class RangeTransport {
  constructor(length, initialData) {
    this.length = length
    this.initialData = initialData
    this.received = []
  }

  onDataRange(begin, data) {
    this.received.push({ begin, data: [...data] })
  }
}

const url = '/study-notes/material/example/file'
const module = { PDFDataRangeTransport: RangeTransport }
const wholeReadLimit = 8 * 1024 * 1024
const aboveLimit = wholeReadLimit + 1
const partial = (begin, end, length, etag = '"version-1"', data = new Uint8Array(end - begin + 1)) => new Response(data, {
  status: 206,
  headers: { 'content-range': `bytes ${begin}-${end}/${length}`, etag },
})

test('a PDF one byte over the whole-read limit only fetches ranges requested by PDF.js', async () => {
  const requests = []
  const controller = new AbortController()
  const source = await loadPdfSource(module, url, {
    signal: controller.signal,
    onRangeError: assert.fail,
    fetch: async (path, { headers, signal }) => {
      assert.equal(path, url)
      assert.equal(signal, controller.signal)
      requests.push(headers)
      return requests.length === 1 ? partial(0, 65535, aboveLimit) : partial(100000, 100001, aboveLimit)
    },
  })
  assert.equal(source.range.length, aboveLimit)
  assert.equal(source.range.initialData.length, 65536)
  assert.equal(source.disableAutoFetch, true)
  assert.equal(source.disableStream, true)
  await source.range.requestDataRange(100000, 100002)
  assert.deepEqual(requests, [
    { Range: 'bytes=0-65535' },
    { Range: 'bytes=100000-100001', 'If-Range': '"version-1"' },
  ])
  assert.deepEqual(source.range.received, [{ begin: 100000, data: [0, 0] }])
})

test('a replaced or truncated PDF never contributes bytes to the open PDF and triggers one failure', async () => {
  for (const changed of [
    () => partial(100000, 100001, aboveLimit, '"version-2"'),
    () => new Response(new Uint8Array([0]), {
      status: 206, headers: { 'content-range': `bytes 100000-100001/${aboveLimit}`, etag: '"version-1"' },
    }),
    () => new Response(new Uint8Array([1, 2, 3])),
  ]) {
    const failures = []
    let first = true
    const source = await loadPdfSource(module, url, {
      signal: new AbortController().signal,
      onRangeError: err => failures.push(err),
      fetch: async () => {
        if (first) { first = false; return partial(0, 65535, aboveLimit) }
        return changed()
      },
    })
    await source.range.requestDataRange(100000, 100002)
    assert.equal(failures.length, 1)
    assert.deepEqual(source.range.received, [])
  }
})

test('an 8 MiB desktop PDF is delivered whole before PDF.js asks for any page', async () => {
  const requests = []
  const data = new Uint8Array(wholeReadLimit)
  data.set([37, 80, 68, 70])
  data.set([7, 8, 9], data.length - 3)
  const source = await loadPdfSource(module, url, {
    signal: new AbortController().signal,
    onRangeError: assert.fail,
    fetch: async (_url, { headers }) => {
      requests.push(headers)
      if (requests.length === 1) return partial(0, 65535, data.length, '"version-1"', data.subarray(0, 65536))
      return partial(0, data.length - 1, data.length, '"version-1"', data)
    },
  })
  assert.ok(source.data instanceof Uint8Array, 'the worker receives the complete byte array')
  assert.equal(source.data.length, wholeReadLimit)
  assert.deepEqual([...source.data.subarray(0, 4)], [37, 80, 68, 70])
  assert.deepEqual([...source.data.subarray(-3)], [7, 8, 9])
  assert.deepEqual(requests, [
    { Range: 'bytes=0-65535' },
    { Range: `bytes=0-${wholeReadLimit - 1}`, 'If-Range': '"version-1"' },
  ])
})

test('replacing a short desktop PDF after the prefix rejects the opening read', async () => {
  let requests = 0
  await assert.rejects(loadPdfSource(module, url, {
    signal: new AbortController().signal,
    onRangeError: assert.fail,
    fetch: async (_url, { headers }) => {
      requests += 1
      return headers['If-Range'] ? new Response(new Uint8Array(100002)) : partial(0, 65535, 100002)
    },
  }), Error)
  assert.equal(requests, 2)
})

test('aborting a whole-file read prevents late bytes from reaching the reader', async () => {
  const controller = new AbortController()
  const started = Promise.withResolvers()
  const response = Promise.withResolvers()
  const pending = loadPdfSource(module, url, {
    signal: controller.signal,
    onRangeError: assert.fail,
    fetch: async (_url, { headers }) => {
      if (!headers['If-Range']) return partial(0, 65535, 100002)
      started.resolve()
      return response.promise
    },
  })
  // Before the whole-file path exists the open resolves without a second fetch.
  const didStart = await Promise.race([started.promise.then(() => true), pending.then(() => false)])
  assert.equal(didStart, true)
  controller.abort()
  response.resolve(partial(0, 100001, 100002))
  await assert.rejects(pending, { name: 'AbortError' })
})

test('small PDFs and older Hosts fall back without requesting unused ranges', async () => {
  const signal = new AbortController().signal
  const options = { signal, onRangeError: assert.fail }
  const fullyReturned = await loadPdfSource(module, url, {
    ...options, fetch: async () => new Response(new Uint8Array([7, 8, 9])),
  })
  assert.deepEqual(fullyReturned, { data: new Uint8Array([7, 8, 9]) })
  const small = await loadPdfSource(module, url, {
    ...options, fetch: async () => partial(0, 2, 3),
  })
  assert.deepEqual(small, { data: new Uint8Array([0, 0, 0]) })
  const older = await loadPdfSource(module, url, {
    ...options,
    fetch: async () => new Response(new Uint8Array(65536), {
      status: 206, headers: { 'content-range': 'bytes 0-65535/100002' },
    }),
  })
  assert.deepEqual(older, { url })
})

test('aborted PDF source does not report a failure or deliver bytes to a closed document', async () => {
  const controller = new AbortController()
  let finish
  const source = await loadPdfSource(module, url, {
    signal: controller.signal,
    onRangeError: assert.fail,
    fetch: async (_url, { headers }) => headers['If-Range']
      ? new Promise(resolve => { finish = resolve })
      : partial(0, 65535, aboveLimit),
  })
  const pending = source.range.requestDataRange(100000, 100002)
  controller.abort()
  finish(partial(100000, 100001, aboveLimit))
  await pending
  assert.deepEqual(source.range.received, [])
})
