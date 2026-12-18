import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { syncDevelopmentPlugin } from '../scripts/sync-dev.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'study-notes-sync-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'checkout')
  const profileDir = join(root, 'profile')
  const installed = join(profileDir, 'node_modules/study-notes')
  const put = (dir, file, text) => {
    const target = join(dir, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text)
  }
  put(source, 'package.json', '{"name":"study-notes","version":"0.4.1"}')
  put(source, 'cordis.patch.yml', '- insert: []\n')
  put(source, 'client.js', "const WEB_ASSET_BASE = '/study-notes/web/'\n")
  put(source, 'web/search-highlight.js', "export { matcher } from './text-search.js'\n")
  put(source, 'web/text-search.js', "export const matcher = 'one'\n")
  put(source, 'web/relation-graph-layout.js', "export const layout = 'one'\n")
  put(source, 'src/db.js', "export const host = 'one'\n")
  put(source, 'locale/zh-CN.json', '{}')
  put(source, 'index.js', "export * from './src/db.js'\n")
  put(source, 'skills/quiz.v1.md', 'Bundled quiz')
  cpSync(source, installed, { recursive: true })
  put(installed, 'skills/quiz.v1.md', 'My customized quiz')
  put(profileDir, 'cordis.patch.yml', '# Keep the existing profile config\n[]\n')
  return {
    source, profileDir, installed,
    change: (file, text) => put(source, file, text),
    read: (file) => readFileSync(join(installed, file), 'utf8'),
    config: join(profileDir, 'cordis.patch.yml'),
  }
}

test('web-only changes publish a complete new generation and keep old module paths available', (t) => {
  const f = fixture(t)
  const first = syncDevelopmentPlugin(f)
  const initialClient = f.read('client.js')
  f.change('web/relation-graph-layout.js', "export const layout = 'two'\n")
  const second = syncDevelopmentPlugin(f)
  assert.notEqual(second.webRevision, first.webRevision)
  assert.notEqual(f.read('client.js'), initialClient)
  assert.ok(f.read('client.js').includes('/' + second.webRevision + '/'))
  const asset = (revision, name) => f.read(`web/.revisions/${revision}/${name}`)
  assert.match(asset(first.webRevision, 'relation-graph-layout.js'), /'one'/)
  assert.match(asset(second.webRevision, 'relation-graph-layout.js'), /'two'/)
  assert.match(asset(second.webRevision, 'search-highlight.js'), /'\.\/text-search.js'/)
  assert.match(asset(second.webRevision, 'text-search.js'), /'one'/)
  assert.equal(f.read('skills/quiz.v1.md'), 'My customized quiz')
  const before = statSync(join(f.installed, 'client.js'))
  const repeated = syncDevelopmentPlugin(f)
  assert.equal(repeated.webRevision, second.webRevision)
  assert.equal(repeated.clientUpdated, false)
  assert.equal(statSync(join(f.installed, 'client.js')).ino, before.ino)
  assert.equal(repeated.hostReloadRequested, false)
})

test('host updates require opt-in and advance only the reload comment in the profile patch', (t) => {
  const f = fixture(t)
  f.change('web/text-search.js', "export const matcher = 'two'\n")
  f.change('src/db.js', "export const host = 'two'\n")
  const patch = readFileSync(f.config)
  const before = statSync(f.config)
  assert.throws(() => syncDevelopmentPlugin(f), /--host/)
  assert.match(f.read('src/db.js'), /'one'/)
  assert.match(f.read('web/text-search.js'), /'one'/)
  assert.equal(statSync(f.config).mtimeMs, before.mtimeMs)
  const result = syncDevelopmentPlugin({ ...f, reloadHost: true })
  assert.equal(result.hostReloadRequested, true)
  assert.match(f.read('src/db.js'), /'two'/)
  assert.match(f.read('web/text-search.js'), /'two'/)
  const reloadComment = /^# study-notes dev reload [a-f0-9-]+\n/
  const first = readFileSync(f.config, 'utf8')
  assert.match(first, reloadComment)
  assert.equal(first.replace(reloadComment, ''), patch.toString())
  syncDevelopmentPlugin({ ...f, reloadHost: true })
  const second = readFileSync(f.config, 'utf8')
  assert.notEqual(first, second)
  assert.equal(second.replace(reloadComment, ''), patch.toString())
})

test('a changed package manifest requires normal installation before anything is copied', (t) => {
  const f = fixture(t)
  const original = f.read('client.js')
  f.change('package.json', '{"name":"study-notes","version":"0.4.2"}')
  f.change('client.js', original + '// New code\n')
  assert.throws(() => syncDevelopmentPlugin({ ...f, reloadHost: true }), /package\.json/)
  assert.equal(f.read('client.js'), original)
})
