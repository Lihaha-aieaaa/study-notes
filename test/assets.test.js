/**
 * The asset route is the only thing in this plugin that turns a filesystem
 * path into something the browser may fetch, so its refusal cases are the
 * test that matters: traversal, encoding tricks, symlink escape, and any
 * extension outside the image allowlist.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ASSET_PREFIX, ASSET_TYPES, resolveAssetFile } from '../src/assets.js'

function withFixture(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-assets-'))
  const root = path.join(dir, 'assets')
  fs.mkdirSync(path.join(root, 'book-1'), { recursive: true })
  fs.writeFileSync(path.join(root, 'book-1', 'fig-001.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  fs.writeFileSync(path.join(root, 'book-1', 'notes.txt'), 'not an image')
  // A file outside the served root that traversal must never reach.
  fs.writeFileSync(path.join(dir, 'secret.png'), Buffer.from([0x00]))
  try {
    return body({ dir, root })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('the prefix and the allowlist are the documented ones', () => {
  assert.equal(ASSET_PREFIX, '/study-notes/assets')
  assert.deepEqual(Object.keys(ASSET_TYPES).sort(), ['.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp'])
})

test('a normal figure resolves inside the root', () => {
  withFixture(({ root }) => {
    const file = resolveAssetFile(root, '/study-notes/assets/book-1/fig-001.png')
    assert.equal(file, fs.realpathSync(path.join(root, 'book-1', 'fig-001.png')))
  })
})

test('query strings and absolute URLs do not confuse the resolution', () => {
  withFixture(({ root }) => {
    const expected = fs.realpathSync(path.join(root, 'book-1', 'fig-001.png'))
    assert.equal(resolveAssetFile(root, '/study-notes/assets/book-1/fig-001.png?v=2'), expected)
    assert.equal(resolveAssetFile(root, 'http://127.0.0.1:53937/study-notes/assets/book-1/fig-001.png'), expected)
  })
})

test('traversal is refused in every spelling', () => {
  withFixture(({ root }) => {
    const attempts = [
      '/study-notes/assets/../../secret.png',
      '/study-notes/assets/book-1/../../../secret.png',
      '/study-notes/assets/%2e%2e/%2e%2e/secret.png',
      '/study-notes/assets/..%2F..%2Fsecret.png',
      '/study-notes/assets/book-1/..%2f..%2f..%2fsecret.png',
    ]
    for (const attempt of attempts) {
      assert.equal(resolveAssetFile(root, attempt), null, `should refuse ${attempt}`)
    }
  })
})

test('non-image extensions are refused even inside the root', () => {
  withFixture(({ root }) => {
    assert.equal(resolveAssetFile(root, '/study-notes/assets/book-1/notes.txt'), null)
    assert.equal(resolveAssetFile(root, '/study-notes/assets/book-1/missing.png'), null)
    assert.equal(resolveAssetFile(root, '/study-notes/assets/book-1'), null)
    assert.equal(resolveAssetFile(root, '/study-notes/assets/'), null)
    assert.equal(resolveAssetFile(root, '/elsewhere/fig-001.png'), null)
    assert.equal(resolveAssetFile(root, '/study-notes/assets/book-1/fig-001.png\0.svg'), null)
  })
})

test('a symlink pointing outside the root is refused', () => {
  withFixture(({ dir, root }) => {
    const link = path.join(root, 'book-1', 'escape.png')
    try {
      fs.symlinkSync(path.join(dir, 'secret.png'), link)
    } catch {
      return // Symlinks unavailable on this filesystem; nothing to assert.
    }
    assert.equal(resolveAssetFile(root, '/study-notes/assets/book-1/escape.png'), null)
  })
})
