import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  statSync, writeFileSync,
} from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

const ASSET_BASE = '/study-notes/web/'
const ASSET_BASE_LINE = `const WEB_ASSET_BASE = '${ASSET_BASE}'`
// This browser helper also participates in the already-loaded Host module graph.
const SHARED_SEARCH = 'web/text-search.js'

function filesUnder(root, folder) {
  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap((entry) => {
    const file = `${folder}/${entry.name}`
    if (file === 'web/.revisions') return []
    if (entry.isDirectory()) return filesUnder(root, file)
    if (entry.isFile()) return [file]
    throw new Error(`Expected a regular development file: ${file}`)
  }).sort()
}

function readIfPresent(file) {
  try {
    return readFileSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function matches(root, file, bytes) {
  return readIfPresent(join(root, file))?.equals(bytes) === true
}

function write(file, bytes) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}

function notifyHost(patch) {
  const original = readIfPresent(patch)
  const text = original?.toString('utf8') ?? '[]\n'
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const body = text.slice(bom.length).replace(/^# study-notes dev reload [a-f0-9-]+\r?\n/, '')
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const next = `${bom}# study-notes dev reload ${randomUUID()}${newline}${body}`
  if (original === null) {
    writeFileSync(patch, next, { flag: 'wx', mode: 0o600 })
    return
  }

  // DSH deduplicates config inputs by content. A single YAML comment makes
  // the change visible to that watcher without changing the profile settings.
  const target = realpathSync(patch)
  const staging = mkdtempSync(join(dirname(target), '.study-notes-reload-'))
  try {
    const pending = join(staging, 'patch.yml')
    writeFileSync(pending, next, { mode: statSync(target).mode & 0o777 })
    if (!readFileSync(target).equals(original)) {
      throw new Error('The profile patch was edited while syncing. Run --host again when ready.')
    }
    renameSync(pending, target)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** Publish a copied development install. DSH watches the client entry as its commit point. */
export function syncDevelopmentPlugin({ source, profileDir, reloadHost = false }) {
  const profile = realpathSync(profileDir)
  const target = realpathSync(join(profile, 'node_modules/study-notes'))
  if (target === realpathSync(source) || !target.startsWith(join(profile, 'node_modules') + sep)) {
    throw new Error('Use a copied study-notes installation inside the target profile.')
  }
  for (const file of ['package.json', 'cordis.patch.yml', ...filesUnder(source, 'locale')]) {
    if (!matches(target, file, readFileSync(join(source, file)))) {
      throw new Error(`${file} changed. Install the package through DSH before syncing code.`)
    }
  }

  const client = readFileSync(join(source, 'client.js'), 'utf8')
  if (client.split(ASSET_BASE_LINE).length !== 2) throw new Error('Missing or duplicate client asset base.')
  const web = filesUnder(source, 'web').map((file) => [file, readFileSync(join(source, file))])
  const hostFiles = filesUnder(source, 'src')
  const installedHostFiles = filesUnder(target, 'src')
  const hostPaths = new Set(hostFiles)
  if (installedHostFiles.some((file) => !hostPaths.has(file))) {
    throw new Error('A Host file was removed. Install the package through DSH before syncing code.')
  }
  const host = ['index.js', ...hostFiles, SHARED_SEARCH].map((file) => [file, readFileSync(join(source, file))])
  const changedHost = host.filter(([file, bytes]) => !matches(target, file, bytes))
  if (!reloadHost && changedHost.length) {
    throw new Error(`Host files changed (${changedHost[0][0]}). Use --host when study tools are idle.`)
  }

  const hash = createHash('sha256')
  for (const [file, bytes] of web) {
    hash.update(file).update('\0').update(createHash('sha256').update(bytes).digest())
  }
  const webRevision = hash.digest('hex').slice(0, 16)
  const revisionDir = join(target, 'web/.revisions', webRevision)
  const nextClient = Buffer.from(client.replace(ASSET_BASE_LINE,
    `const WEB_ASSET_BASE = '${ASSET_BASE}.revisions/${webRevision}/'`))
  const stage = join(target, '.sync-dev')
  mkdirSync(stage)
  try {
    if (!existsSync(revisionDir)) {
      mkdirSync(dirname(revisionDir), { recursive: true })
      for (const [file, bytes] of web) write(join(stage, file), bytes)
      // A new import always sees a whole tree, including its relative imports.
      renameSync(join(stage, 'web'), revisionDir)
    }

    const update = (file, bytes) => {
      if (matches(target, file, bytes)) return false
      const output = join(target, file)
      mkdirSync(dirname(output), { recursive: true })
      const pending = join(stage, 'next-file')
      writeFileSync(pending, bytes)
      renameSync(pending, output)
      return true
    }
    // Direct reader pages and the shared Host import keep their canonical URLs.
    for (const [file, bytes] of web) update(file, bytes)
    if (reloadHost) {
      for (const [file, bytes] of changedHost) update(file, bytes)
      notifyHost(join(profile, 'cordis.patch.yml'))
    }
    const clientUpdated = update('client.js', nextClient)
    return { webRevision, clientUpdated, hostReloadRequested: reloadHost }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [profileDir, ...flags] = process.argv.slice(2)
  if (!profileDir || profileDir.startsWith('-') || (flags.length && (flags.length !== 1 || flags[0] !== '--host'))) {
    console.error('Usage: node scripts/sync-dev.mjs <DSH profile directory> [--host]')
    process.exitCode = 1
  } else {
    try {
      const result = syncDevelopmentPlugin({
        source: resolve(import.meta.dirname, '..'), profileDir, reloadHost: flags.length > 0,
      })
      console.log(JSON.stringify(result))
    } catch (error) {
      console.error(error.message)
      process.exitCode = 1
    }
  }
}
