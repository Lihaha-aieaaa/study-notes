/**
 * t106: PDF.js is vendored, offline, and pinned.
 *
 * The Electron build has no built-in PDF viewer (an iframe pointing at the file
 * route renders blank), so the reader must rasterise pages itself. These checks
 * pin the two files that engine needs and keep them local — a CDN URL here would
 * mean a blank reader on any machine without network.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const VENDOR = path.join(ROOT, 'web', 'vendor', 'pdfjs')

const stat = (name) => fs.statSync(path.join(VENDOR, name))

test('pdf.js and its worker are vendored next to the other assets', () => {
  assert.ok(stat('pdf.min.mjs').size > 200_000, 'the engine bundle must be present')
  assert.ok(stat('pdf.worker.min.mjs').size > 500_000, 'the worker bundle must be present')
  assert.ok(fs.existsSync(path.join(VENDOR, 'LICENSE.txt')), 'the licence travels with it')
})

test('the vendored bundle never fetches anything from a CDN', () => {
  for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const source = fs.readFileSync(path.join(VENDOR, name), 'utf8')
    // Import-time fetches would be `import("https://…")` / `fetch("https://…")`.
    assert.doesNotMatch(source, /import\(\s*["']https?:/, `${name} must not import from a URL`)
    assert.doesNotMatch(source, /fetch\(\s*["']https?:/, `${name} must not fetch from a URL`)
  }
})

test('the asset route serves these two file types (they are .mjs)', () => {
  const reader = fs.readFileSync(path.join(ROOT, 'src', 'reader.js'), 'utf8')
  assert.match(reader, /'\.mjs': 'text\/javascript/, 'the web asset route must allow .mjs')
})

test('the PDF.js native JPEG override requires a validated DSH Chromium and a decoder', () => {
  const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
  const start = source.indexOf('    function pdfImageDecoderOverride(')
  const end = source.indexOf('    let pdfModuleFlight', start)
  assert.ok(start >= 0 && end > start, 'the reader has a single compatibility gate')
  const option = new Function('globalThis', `${source.slice(start, end)}\nreturn pdfImageDecoderOverride()`)
  const running = (protocol, userAgent, ImageDecoder = class {}) => ({ location: { protocol }, navigator: { userAgent }, ImageDecoder })
  assert.equal(option(running('dsh-app:', 'Mozilla/5.0 Chrome/152.0.0.0 Electron/44.7.0')), true)
  assert.equal(option(running('dsh-app:', 'Chrome/153.0.0.0')), true)
  assert.equal(option(running('dsh-app:', 'Chrome/151.0.0.0')), undefined)
  assert.equal(option(running('dsh-app:', 'DSH')), undefined)
  assert.equal(option(running('dsh-app:', 'Chrome/152.0.0.0', null)), undefined)
  assert.equal(option(running('https:', 'Chrome/152.0.0.0')), undefined)
})
