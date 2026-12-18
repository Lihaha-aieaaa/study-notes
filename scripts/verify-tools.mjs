#!/usr/bin/env node
/**
 * Verify **every registered tool** against the **real** Host registry.
 *
 * `node --test` proves our definitions are shaped correctly against a stub that
 * mirrors the Host contract. This script goes one step further and mounts the
 * actual `@deepseek-ai/dsh-tools` `ToolRuntime` from the installed Harness
 * (inside `app.asar`) into a real Cordis `Context`, registers the plugin's tools
 * through `registerTools()`, asks the registry for the model-facing schemas,
 * and executes every tool **once** through `ctx.tools.execute()` — the same
 * path a model call takes: argument validation, output-schema validation,
 * `output.render`, guards, post-execute, result materialization.
 *
 * It needs the Harness app on disk (the packages live in the app bundle), so it
 * is a script and not part of `node --test`:
 *
 * ```bash
 * ELECTRON_RUN_AS_NODE=1 \
 *   "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
 *   plugins/study-notes/scripts/verify-tools.mjs
 * ```
 *
 * The record it writes (`scripts/tool-call-record.json`) is the evidence that
 * every registered tool has a real invocation: input arguments, `isError`, the
 * model-facing `content`, and the structured `value`.
 *
 * It asserts **per-tool coverage**, not just a tool count: every name in
 * `TOOL_NAMES` must have at least one real call, and any tool at zero exits 1.
 * Counting names only was a false green once (t29 added three tools; the script
 * stayed at seven calls and still passed). The three FSRS tools are exercised
 * here too — `study_review_queue` and `study_params` are read-only, and
 * `study_review_record` writes its one event into this script's **in-memory**
 * database, which is discarded on exit, so no review history is left behind.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { openDatabase } from '../src/db.js'
import { createExplanationFeedbackStore, EXPLANATION_FEEDBACK_FILE } from '../src/explanation-feedback.js'
import { ensureLayout, layout } from '../src/paths.js'
import { createSelectionStore } from '../src/selections.js'
import { TOOL_NAMES, registerTools } from '../src/tools/index.js'
import { registerMaterial } from '../src/ingest/registry.js'
import { buildOrderFixturePdf, buildScannedFixturePdf } from '../test-support/pdf-fixture.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = path.resolve(HERE, '..')

/** Where the Harness keeps its packages (overridable for another install). */
const HOST_ROOT = process.env.DSH_ASAR_DIR
  ?? '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh'

/**
 * Load the Host's own modules. `createRequire` resolves from the app bundle's
 * package.json, which is how a script outside the bundle can reach them.
 *
 * @param {string} name
 * @returns {any}
 */
function requireHost(name) {
  const require = createRequire(path.join(HOST_ROOT, 'package.json'))
  return require(name)
}

/**
 * A `systemPrompt` stand-in: the tools service only needs to register its
 * schema section, and this script is not rendering a prompt.
 *
 * @returns {object}
 */
function stubSystemPrompt() {
  return {
    tools() {
      return () => {}
    },
    section() {
      return () => {}
    },
    getSectionOrder() {
      return 0
    },
  }
}

async function main() {
  if (!fs.existsSync(path.join(HOST_ROOT, 'package.json'))) {
    console.error(`Host packages not found at ${HOST_ROOT}\nSet DSH_ASAR_DIR to <app.asar>/dsh and re-run.`)
    process.exit(2)
  }
  const { Context } = requireHost('@deepseek-ai/cordis')
  const { ToolRuntime } = requireHost('@deepseek-ai/dsh-tools')

  const ctx = new Context()
  ctx.systemPrompt = stubSystemPrompt()
  // The real registry, with the real presentation mode (native = tools are
  // called directly, which is what this profile uses).
  new ToolRuntime(ctx, { mode: 'native' })
  // Newer DSH versions install the native executor separately from the registry.
  const batchMode = typeof ctx.tools.setExecutor === 'function'
  if (batchMode) {
    const { NativeToolExecutor } = requireHost('@deepseek-ai/dsh-tool-executor-native')
    ctx.tools.setExecutor(new NativeToolExecutor(ctx))
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'study-notes-verify-'))
  const paths = ensureLayout(layout(path.join(dir, 'data')))
  const db = openDatabase(':memory:')
  const selections = createSelectionStore()
  const explanationFeedback = createExplanationFeedbackStore(path.join(paths.dataDir, EXPLANATION_FEEDBACK_FILE))
  const logLines = []

  try {
    // A real book: two text pages, a decodable figure, a formula placeholder.
    const bookPath = path.join(dir, 'books', '物理', '选择性必修第二册.pdf')
    fs.mkdirSync(path.dirname(bookPath), { recursive: true })
    fs.writeFileSync(bookPath, buildOrderFixturePdf())
    const material = registerMaterial(db, bookPath)
    const scannedPath = path.join(dir, 'books', '地理图册.pdf')
    fs.writeFileSync(scannedPath, buildScannedFixturePdf(2))
    registerMaterial(db, scannedPath)

    const disposeTools = registerTools(ctx, {
      db,
      paths,
      selections,
      explanationFeedback,
      setLanguage: (language) => language === 'zh',
      log: (line) => logLines.push(line),
    })

    const schemas = ctx.tools.schemas()
    const names = schemas.map((schema) => schema.name)
    console.log('tools visible to the model:', names.join(', '))

    const selection = selections.put({
      text: '感应电动势 $\\varepsilon = -\\dfrac{d\\Phi}{dt}$，负号表示阻碍磁通变化。[图]',
      title: '物理 选择性必修第二册',
      materialId: material.id,
      page: 1,
      pageEnd: 1,
      paraStart: 2,
      paraEnd: 2,
      blocks: 2,
      images: [`${material.id}/fig-001.png`],
    })

    /** One real registry call. */
    const calls = []
    let callSeq = 0
    const run = async (name, args) => {
      callSeq += 1
      const callId = `verify-${callSeq}-${name}`
      const signal = new AbortController().signal
      const result = batchMode
        ? (await ctx.tools.execute({ calls: [{ id: callId, name, arguments: JSON.stringify(args) }], signal })).results[0].result
        : await ctx.tools.execute({ name, callId, arguments: args, signal })
      const record = {
        seq: callSeq,
        name,
        arguments: args,
        isError: result.isError === true,
        error: result.isError === true ? String(result.error?.message ?? result.error) : undefined,
        content: result.content,
        value: result.value,
      }
      calls.push(record)
      const text = (result.content ?? []).map((part) => part?.text ?? '').join('\n').trim()
      console.log(`\n── ${name} ${JSON.stringify(args)}\n${result.isError ? 'ERROR: ' : ''}${text}`)
      return record
    }

    await run('study_note_create', { knowledgePoint: '法拉第电磁感应定律', selectionId: selection.id })
    // An invalid selection must fail through the real error path, with the
    // contract wording unchanged.
    await run('study_note_create', { knowledgePoint: '失效选区', selectionId: 's-does-not-exist' })
    const created = calls[0]
    const noteId = created.value?.noteId
    await run('study_note_find', { query: '法拉第' })
    const opened = await run('study_note_open', { noteId })
    const changed = await run('study_note_update', {
      noteId, rev: opened.value?.rev, body: '检验原笔记能保存模型整理的完整讲解。',
      sources: [{ materialId: material.id, page: 2 }],
    })
    if (changed.isError || changed.value?.noteId !== noteId || changed.value?.rev !== opened.value?.rev + 1) {
      throw new Error('study_note_update did not save a new revision of the existing note')
    }
    if (changed.value?.sources?.[0]?.materialId !== material.id || changed.value?.sources?.[0]?.page !== 2) {
      throw new Error('study_note_update did not save the requested source page')
    }
    const teachingBody = '## 核心\n磁通量变化时产生感应电动势。\n\n## 例子\n把磁铁靠近线圈，穿过线圈的磁通量改变。'
    const written = await run('study_note_create', {
      knowledgePoint: '磁通量变化', body: teachingBody, sources: [{ materialId: material.id, page: 1 }], push: false,
    })
    if (written.isError || db.prepare('SELECT body FROM notes WHERE id = ?').get(written.value?.noteId)?.body !== teachingBody) {
      throw new Error('study_note_create did not save the authored body')
    }
    const quizContext = await run('study_quiz_start', { noteId: written.value.noteId })
    const savedQuiz = await run('study_quiz_start', {
      noteId: written.value.noteId,
      questions: [{
        kind: '比较磁通量变化',
        prompt: '同一线圈中磁通量的变化量相同，第二次用时减半。第二次的平均感应电动势大小变为第一次的几倍？',
        answer: '两倍。平均感应电动势大小等于磁通量变化量的绝对值除以所用时间，再乘线圈匝数。',
      }],
    })
    if (quizContext.isError || quizContext.value?.note?.body !== teachingBody ||
        savedQuiz.isError || savedQuiz.value?.questionCount !== 1) {
      throw new Error('study_quiz_start did not read the note and save the authored question')
    }
    await run('study_source_open', { query: '物理' })
    await run('study_source_open', { materialId: material.id, page: 2 })
    const movedPath = path.join(dir, 'books', '物理', '移动后的讲义.pdf')
    fs.renameSync(bookPath, movedPath)
    const moved = registerMaterial(db, movedPath)
    const relinked = await run('study_source_relink', { materialId: material.id, path: movedPath })
    if (relinked.isError || relinked.value?.materialId !== moved.id || relinked.value?.merged !== true) {
      throw new Error('study_source_relink did not consolidate the two registrations')
    }
    // The ordering tool (t22) is read-only here: this script verifies that every
    // registered tool can be *reached* through the real registry, not that each
    // one mutates state.
    await run('study_material_order', { list: true })
    // t46: read-only list of the typed edges (the tool's write paths are covered
    // by test/graph-edge-tool.test.js; this call proves the tool is reachable).
    await run('study_graph_edge', { action: 'list' })
    // t56: 只读导出（写到临时目录，验完由脚本自己清掉）。
    await run('study_export_md', { outDir: 'export-verify' })
    // t63: 学习模式的 skill 文本。脚本里没有真实会话，所以这里验的是
    // 「未接线/关闭时返回空」——正是普通编程会话该看到的东西。
    await run('study_skill_text', { sessionId: 'verify-tools' })
    await run('study_pipeline_run', { materialId: material.id, targetChars: 200 })

    // t30: the FSRS loop (t29) must be exercised too, or this script is green
    // about tools nobody ever ran.
    await run('study_review_queue', { previewDays: 3 })
    await run('study_params', { action: 'get' })
    await run('study_params', { action: 'get' })
    const reviewLogBefore = Number(db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n)
    // t68：评分只认显式动作，脚本模拟的是「用户已确认」的那一次点击。
    const recorded = await run('study_review_record', { noteId, grade: 3, confirmed: true })
    const reviewLogAfter = Number(db.prepare('SELECT COUNT(*) AS n FROM review_log').get().n)
    // The write is the point of that call, so exactly one event is expected — in
    // this script's in-memory database only (see the header).
    const reviewLogDelta = reviewLogAfter - reviewLogBefore
    if (!recorded.isError && reviewLogDelta !== 1) {
      console.error(`study_review_record appended ${reviewLogDelta} events, expected exactly 1`)
    }

    await run('study_note_delete', { noteId })
    await run('study_set_language', { language: 'zh' })
    // This registry-only fixture has no Agent. Exercise the explicit
    // no-session path; host.test.js verifies the session-owned command.
    await run('study_graph_focus', { roots: [] })
    const feedback = await run('study_explanation_feedback', { action: 'list' })
    if (feedback.value?.ok !== true || feedback.value.entries.length !== 0) {
      throw new Error('feedback registry should return the empty local ledger')
    }

    const toolCounts = Object.fromEntries(TOOL_NAMES.map((name) => [name, 0]))
    for (const call of calls) {
      if (Object.hasOwn(toolCounts, call.name)) toolCounts[call.name] += 1
    }
    const record = {
      generatedAt: new Date().toISOString(),
      // Coverage is the claim this file backs: 10 declared tools, 10 really called.
      declaredTools: [...TOOL_NAMES],
      toolCounts,
      toolsAllCalled: TOOL_NAMES.every((name) => toolCounts[name] > 0),
      reviewLogDelta,
      host: HOST_ROOT,
      node: process.version,
      registry: '@deepseek-ai/dsh-tools (ToolRuntime, mode=native)',
      schemas,
      pipelineLog: logLines,
      calls,
    }
    const outFile = path.join(HERE, 'tool-call-record.json')
    fs.writeFileSync(outFile, `${JSON.stringify(record, null, 2)}\n`)
    console.log(`\nwrote ${outFile}`)

    const failures = calls.filter((call) => call.isError && !call.name.startsWith('study_note_create'))
    const expectedFailures = calls.filter((call) => call.isError)
    console.log(`\nregistry schemas: ${schemas.length}`)
    console.log(`calls: ${calls.length} (${expectedFailures.length} expected failures, ${failures.length} unexpected)`)
    console.log('\nper-tool calls (every declared tool must be > 0):')
    const width = Math.max(...TOOL_NAMES.map((name) => name.length))
    for (const name of TOOL_NAMES) {
      const count = toolCounts[name]
      console.log(`  ${name.padEnd(width)}  ${String(count).padStart(2)}${count === 0 ? '   ← NEVER CALLED' : ''}`)
    }
    disposeTools()
    db.close()
    explanationFeedback.close()
    fs.rmSync(dir, { recursive: true, force: true })
    // The registry must expose exactly the tools this package declares — and the
    // count must come from the declaration, never from a literal: it was `6` once
    // and silently went stale the moment a seventh tool landed (`TOOL_NAMES` is
    // the single source; `test/tools.test.js` asserts the same list).
    const expectedNames = [...TOOL_NAMES]
    const missing = expectedNames.filter((name) => !names.includes(name))
    const unexpected = names.filter((name) => !expectedNames.includes(name))
    if (missing.length > 0 || unexpected.length > 0) {
      console.error(
        `registry tool set mismatch: declared ${expectedNames.length} (${expectedNames.join(', ')}), `
        + `registered ${names.length} (${names.join(', ')})`,
      )
      if (missing.length > 0) console.error(`  missing from the registry: ${missing.join(', ')}`)
      if (unexpected.length > 0) console.error(`  registered but not declared: ${unexpected.join(', ')}`)
      process.exit(1)
    }
    const neverCalled = TOOL_NAMES.filter((name) => toolCounts[name] === 0)
    if (neverCalled.length > 0) {
      console.error(`\nthese declared tools were never called: ${neverCalled.join(', ')}`)
      process.exit(1)
    }
    if (!record.toolsAllCalled) process.exit(1)
    if (!recorded.isError && reviewLogDelta !== 1) process.exit(1)
    if (failures.length > 0) process.exit(1)
  } catch (error) {
    db.close()
    explanationFeedback.close()
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

await main()
