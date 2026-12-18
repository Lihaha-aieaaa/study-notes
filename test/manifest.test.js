/**
 * Structural test: the manifest, the patch and the shipped files agree.
 *
 * This is the cheapest guard there is against the two mistakes that make a
 * bundle silently do nothing — a patch row that names a different package than
 * `package.json`, and a `files` list that omits a runtime module.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { SKILL_SKELETONS, SKILL_SUBJECTS } from '../src/study-mode.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const patch = fs.readFileSync(path.join(ROOT, 'cordis.patch.yml'), 'utf8')

test('bundle manifest declares both halves', () => {
  assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh?.client?.platform, 'web')
  assert.equal(manifest.exports?.['.'], './index.js')
  assert.equal(manifest.exports?.['./client'], './client.js')
})

test('the patch inserts exactly one row naming this package', () => {
  const rows = [...patch.matchAll(/^\s*-\s*id:\s*(\S+)\s*$/gm)].map((match) => match[1])
  assert.deepEqual(rows, ['study-notes'])
  assert.match(patch, /name:\s*'study-notes'/)
  // A client Loader row would mount the browser half twice; it must not exist.
  assert.doesNotMatch(patch, /client\.js/)
})

test('the plugin pulls in no package dependencies', () => {
  // The whole point of the storage choice: nothing to compile, nothing to
  // install. Any dependency here would reintroduce a pnpm/native step.
  assert.equal(manifest.dependencies, undefined)
  assert.equal(manifest.devDependencies, undefined)
  assert.equal(manifest.peerDependencies, undefined)
})

/**
 * Expand one `files` entry into the repository-relative paths it matches.
 *
 * `*` stays inside a path segment, `**` crosses segments — enough for the two
 * shapes this manifest uses, and strict enough that a typo matches nothing.
 *
 * @param {string} entry
 * @returns {string[]}
 */
function expand(entry) {
  if (!entry.includes('*')) return [entry]
  const pattern = new RegExp(
    `^${entry
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      // One pass: a second replace would also rewrite the `*` in the group
      // quantifier this one inserts.
      .replace(/\*\*\/|\*/g, (match) => (match === '**/' ? '(?:[^/]+/)*' : '[^/]*'))}$`,
  )
  const walk = (dir) => {
    const out = []
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name)
      const relative = path.relative(ROOT, full).split(path.sep).join('/')
      if (item.isDirectory()) out.push(...walk(full))
      else out.push(relative)
    }
    return out
  }
  return walk(ROOT).filter((relative) => pattern.test(relative))
}

test('every shipped path in `files` exists', () => {
  const literal = manifest.files.filter((entry) => !entry.includes('*'))
  assert.ok(literal.length >= 5, `expected the runtime files to be listed, got ${JSON.stringify(manifest.files)}`)
  for (const entry of literal) {
    assert.ok(fs.existsSync(path.join(ROOT, entry)), `missing shipped file: ${entry}`)
  }
  // Every glob must match something.
  for (const entry of manifest.files.filter((value) => value.includes('*'))) {
    assert.ok(expand(entry).length > 0, `glob ${entry} matches nothing`)
  }
})

test('no runtime module is left out of the shipped file list', () => {
  // A module outside `files` works in the workspace and vanishes once the
  // plugin is packed, which is the kind of bug that only shows up installed.
  const shipped = new Set(manifest.files.flatMap((entry) => expand(entry)))
  const stack = [path.join(ROOT, 'src')]
  const modules = []
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name)
      if (item.isDirectory()) stack.push(full)
      else if (item.name.endsWith('.js')) modules.push(path.relative(ROOT, full).split(path.sep).join('/'))
    }
  }
  assert.ok(modules.length > 10, `expected the ingest modules, found ${modules.length}`)
  const missing = modules.filter((module) => !shipped.has(module))
  assert.deepEqual(missing, [], `modules missing from package.json files: ${missing.join(', ')}`)
})

test('the installable package includes the active skills and excludes test files', () => {
  const shipped = new Set(manifest.files.flatMap((entry) => expand(entry)))
  for (const { file } of [...SKILL_SKELETONS, ...SKILL_SUBJECTS]) {
    assert.ok(shipped.has(`skills/${file}`), `missing packaged skill: ${file}`)
  }
  assert.deepEqual([...shipped].filter((file) => /(^|\/)test\/|\.test\.[cm]?js$/.test(file)), [])
})

test('both locales describe the plugin, not the template', () => {
  for (const locale of ['en', 'zh']) {
    const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', `${locale}.json`), 'utf8'))
    assert.ok(typeof dict.meta?.title === 'string' && dict.meta.title.length > 1, `${locale}: meta.title`)
    assert.ok(typeof dict.meta?.description === 'string' && dict.meta.description.length > 10, `${locale}: meta.description`)
    assert.doesNotMatch(dict.meta.title, /decoration|my-plugin/i)
  }
})

test('the icon is a well-formed standalone SVG', () => {
  const svg = fs.readFileSync(path.join(ROOT, 'icon.svg'), 'utf8')
  assert.match(svg, /^<svg[\s>]/)
  assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(svg, /<\/svg>\s*$/)
  assert.ok(Buffer.byteLength(svg) < 256 * 1024)
})


test('the installable package includes the vendored FSRS licenses', () => {
  const shipped = new Set(manifest.files.flatMap((entry) => expand(entry)))
  for (const file of ['src/vendor/fsrs/ts-fsrs.LICENSE', 'src/vendor/fsrs/srs-kit.LICENSE']) {
    assert.ok(shipped.has(file), `missing packaged license: ${file}`)
  }
})
