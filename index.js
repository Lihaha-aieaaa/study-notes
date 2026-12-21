/**
 * study-notes — Host half.
 *
 * Responsibilities in milestone 1:
 *  1. own the data directory (`$DSH_HOME/study-notes`) and the SQLite database;
 *  2. publish the read-only figure route the GenUI `image` component can load,
 *     plus the note / material / selection endpoints (src/reader.js);
 *  3. publish the reader page the sidebar tab frames;
 *  4. register the six model tools of design doc §4.13 (src/tools/).
 *
 * The browser half lives in `client.js` and is discovered through
 * `package.json` `dsh.client`; no client Loader row is inserted by the patch.
 *
 * Export form: the documented `apply(ctx, config)` + optional `inject` form
 * (cordis-plugin-development → references/host-plugin.md, "Host plugin export
 * forms"). No default service class, and the two forms are not mixed.
 *
 * @module study-notes
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createSkillChangeObserver, createSkillContext } from './src/skill-change-notice.js'
import { openDatabase } from './src/db.js'
import { createExplanationFeedbackStore, EXPLANATION_FEEDBACK_FILE } from './src/explanation-feedback.js'
import { collectGarbage, createIdleCollector, IDLE_GC_MS } from './src/gc.js'
import { SKILL_SUBJECTS, STUDY_MODE_FILE, createStudyModeStore } from './src/study-mode.js'
import { ensureLayout, layout, resolveDataDir } from './src/paths.js'
import { SIDEBAR_COMMAND_PATH, createSidebarCommandHandler, createSidebarCommands } from './src/sidebar-command-route.js'
import { NOTE_CONTEXT_PATH, createNoteContext, createNoteContextHandler } from './src/note-context-route.js'
import { createNoteSelectionStore } from './src/graph-selection.js'
import { registerHostRoutes } from './src/reader.js'
import { createSelectionStore } from './src/selections.js'
import { registerTools } from './src/tools/index.js'

/** Package root, resolved from this module's own URL (works from any cwd). */
const HERE = path.dirname(fileURLToPath(import.meta.url))

/**
 * Hard dependencies on two Host services.
 *
 * - `webServer` is the `@deepseek-ai/dsh-host-webserver` service ("Web
 *   route-registration plugin: HTTP and upgrade routes ..."). Every published
 *   surface is an HTTP route, so in a headless profile this plugin has nothing
 *   to offer and failing activation loudly beats mounting furniture whose UI
 *   is unreachable.
 * - `tools` is the model tool registry (`@deepseek-ai/dsh-tools`). The six
 *   tools are the plugin's other half; without the registry the plugin cannot
 *   do the one thing the user asks for ("把这个作为 XX 的笔记").
 */
export const inject = ['webServer', 'tools']

/**
 * Activate the plugin.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ dataDir?: string }} [config]
 */
export function apply(ctx, config = {}) {
  const paths = ensureLayout(layout(resolveDataDir(config)))
  const db = openDatabase(paths.databaseFile)
  // One selection per Host process, deliberately not persisted: a selection
  // that outlived the process would silently be a different thing than what
  // the user is looking at (src/selections.js).
  const selections = createSelectionStore()
  // The graph's "N 张笔记" selection is a **separate** store with its own route
  // and its own chip: clearing one must never clear the other (t4 acceptance).
  const noteSelections = createNoteSelectionStore()
  const sidebarCommands = createSidebarCommands()
  const noteContext = createNoteContext()

  async function setLanguage(language) {
    const settings = ctx.get?.('settings')
    if (!settings) return false
    const read = () => settings.describe({ redactSecrets: true }).find((entry) => entry.ns === 'locale')
    const current = read()
    if (!current) return false
    if (current.value.preference === language) return true
    try {
      await settings.update('locale', { preference: language }, current.revision)
    } catch (error) {
      if (error.name !== 'SettingsConflictError') throw error
    }
    return read()?.value.preference === language
  }

  // 学习模式（t63）：**按会话 id** 存，不建宿主 preset。状态文件跟库放在一起
  // （<数据目录>/study-mode.json），整目录复制备份时一起带走。
  const skillsDir = path.join(HERE, 'skills')
  ctx.on?.('tools/execute', createSkillChangeObserver(skillsDir), { global: true })
  const studyModeStore = createStudyModeStore({ file: path.join(paths.dataDir, STUDY_MODE_FILE) })
  const studyMode = { store: studyModeStore, skillsDir }
  const explanationFeedback = createExplanationFeedbackStore(path.join(paths.dataDir, EXPLANATION_FEEDBACK_FILE))

  // A named native entry at the first admitted step, refreshed if the group changes.
  const guidanceByAgent = new WeakMap()
  ctx.on?.('agent/pre-step', async ({ agent, turn, signal }, next) => {
    const decision = await next()
    if (decision.kind !== 'enter' || signal?.aborted || !agent?.session) return decision
    const mode = studyModeStore.get(agent.session.header?.id)
    if (!mode.enabled) {
      guidanceByAgent.delete(agent)
      return decision
    }
    const previous = guidanceByAgent.get(agent)
    if (previous?.turn === turn && previous.subject === mode.subject) return decision
    const group = SKILL_SUBJECTS.find(item => item.id === mode.subject)
    const text = '本轮学习模式 · ' + group.label + '组。按题精讲、冲刺或 DDL 用 sprint；常规讲解用 explain，出题、答题批改和复查用 quiz，把资料拆成知识点或笔记用 split。'
      + '取篇时用 concepts 带上概念、同义词或可迁移原理。已知当前笔记时传 anchorNoteId。核实旧知再串讲。'
      + '遇到这些任务，在作答前主动调用 study_skill_text({part: 对应篇名})。换组后重取，按返回的现行规则执行；用户这次的具体要求优先。备考讲评说清关键公式考场是否给、需记还是可推，未核实不猜。'
      + '按笔记批改时，回复前用 study_quiz_start 的 followUp 记录具体错步或清除已独立做对的待练项。下次先换题复查 pending。无需改变评分或排期。'
      + '结合上下文判断反馈。用户自己的可复用偏好或反复指出的问题，提炼为规则，按本机采纳条件用 study_explanation_feedback 保存或更新，告知篇目和编号。仅针对当次的要求、假设、引用和询问不写。'
    guidanceByAgent.set(agent, { turn, subject: mode.subject })
    return { ...decision, messages: [...decision.messages, createSkillContext(text, 'instructions')] }
  }, { global: true })

  // 资源回收（t59）：启动时清一次 + 最后一次写入后闲置 30 分钟再清一次。
  // **没有常驻服务**：只有一个 setTimeout，每次写入重排；进程退出就没了。
  const gcLog = (line) => ctx.logger?.info?.(`study-notes: ${line}`)
  const gc = createIdleCollector({
    idleMs: IDLE_GC_MS,
    collect: () => collectGarbage(db, paths, { log: gcLog }),
    log: gcLog,
  })
  const gcApi = {
    afterWrite: () => gc.touch(),
    afterDelete: () => gc.runNow(),
    runNow: () => gc.runNow(),
    stop: () => gc.stop(),
    pending: () => gc.pending(),
    idleMs: gc.idleMs,
  }
  // 启动即清一次：上次进程留下的孤儿资源不该等下一次写入才收。
  try {
    gc.runNow()
  } catch (error) {
    gcLog(`启动清理失败（忽略）：${error?.message ?? error}`)
  }
  ctx.effect(
    () => () => gc.stop(),
    'study-notes: idle resource collector',
  )

  // Three optional Host seams behind the token readout, all read lazily:
  //  - `agents` resolves a session id to a live Agent whose `.session` is the
  //    Session holding the log;
  //  - `sessionProjections` serves the durable `tokenUsage` fold that
  //    `@deepseek-ai/dsh-token-meter` registers — the authoritative spend;
  //  - `tokenMeter` prices the *next* request (context pressure).
  // A Host missing any of them still serves real numbers from the ones it has,
  // and the UI prints "拿不到" for the half that is absent.
  const getAgent = (sessionId) => {
    if (typeof ctx.get !== 'function') return undefined
    return ctx.get('agents')?.get?.(sessionId)
  }
  const getProjections = () => (typeof ctx.get === 'function' ? ctx.get('sessionProjections') : undefined)
  const getMeter = () => (typeof ctx.get === 'function' ? ctx.get('tokenMeter') : undefined)

  // Close the connection when the fiber disposes (HMR reload, profile change).
  ctx.effect(
    () => () => {
      try {
        db.close()
      } catch {
        // Already closed — nothing to release.
      }
    },
    'study-notes: database connection',
  )

  ctx.effect(
    () =>
      registerHostRoutes(ctx.webServer, {
        htmlPath: path.join(HERE, 'web', 'reader.html'),
        assetsDir: paths.assetsDir,
        db,
        paths,
        selections,
        noteSelections,
        getAgent,
        getProjections,
        getMeter,
        gc: gcApi,
        studyMode,
      }),
    'study-notes: reader + asset + note + material + selection + quiz + template + graph routes',
  )

  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: 'exact', path: SIDEBAR_COMMAND_PATH, handler: createSidebarCommandHandler(sidebarCommands),
    })
    return () => {
      unregister()
      sidebarCommands.dispose()
    }
  }, 'study-notes: sidebar commands')

  ctx.effect(() => {
    const unregister = ctx.webServer.register({
      kind: 'exact', path: NOTE_CONTEXT_PATH, handler: createNoteContextHandler(db, noteContext),
    })
    const detach = ctx.on?.('session/event', (session, event) => noteContext.capture(session, event), { global: true })
    return () => {
      detach?.()
      unregister()
    }
  }, 'study-notes: current note')

  ctx.effect(
    () => {
      const disposeTools = registerTools(ctx, {
        async confirmPrerequisite({ from, to, evidence }, exec) {
          const service = ctx.get?.('userQuestions')
          if (!service?.ask || !exec?.agent || exec.signal?.aborted) return false
          const label = '确认前置'
          const result = await service.ask({
            questions: [{
              id: 'prerequisite',
              question: `先掌握「${from}」才能学「${to}」吗？\n依据：${evidence}\n确认后写入知识图谱。`,
              options: [{ label: '暂不添加' }, { label }],
            }],
            agent: exec.agent, signal: exec.signal, wait: { callId: exec.callId },
          })
          const answer = result?.answers?.find(a => a.id === 'prerequisite')
          return !exec.signal?.aborted && !answer?.custom && answer?.selected?.length === 1 && answer.selected[0] === label
        },
        db,
        paths,
        selections,
        gc: gcApi,
        log: (line) => ctx.logger?.info?.(`study-notes: ${line}`),
        studyMode,
        explanationFeedback,
        skillsDir,
        setLanguage,
        requestGraphFocus: sidebarCommands.request,
        requestNoteOpen: sidebarCommands.request,
        noteContext,
      })
      return () => {
        disposeTools()
        explanationFeedback.close()
      }
    },
    'study-notes: model tools',
  )

  return { paths, db, selections, noteSelections, gc: gcApi, studyMode: studyModeStore }
}

/** Exported for tests and for later milestones that seed the database. */
export { openDatabase } from './src/db.js'
export { layout, resolveDataDir } from './src/paths.js'
export { ASSET_PREFIX, figureRef, figureUrl, resolveAssetFile, resolveFigure } from './src/assets.js'
export { MATERIAL_PATH } from './src/material-route.js'
export { NOTE_PATH, noteUrl } from './src/note-page.js'
export { READER_PATH } from './src/reader.js'
export { SELECTION_PATH, GRAPH_SELECTION_PATH } from './src/selection-route.js'
export { QUIZ_PATH } from './src/quiz-route.js'
export { GRAPH_PATH, graphPayload, outlineForMaterials } from './src/graph-route.js'
export { buildOutline, locatePage, isTocPage } from './src/outline.js'
export { buildGraphViews, chapterView, focusNodes, relationsView, tagView, TAG_DIMENSIONS } from './src/graph-views.js'
export { displayLabel, gridLayout, layoutView, treeLayout } from './src/graph-layout.js'
export { USAGE_PATH, emptyTotals, readPressure, readTokenUsageProjection, summarizeUsage, totalsFromBuckets, usageReport } from './src/usage.js'
export { createNoteSelectionStore, MAX_GRAPH_NOTES } from './src/graph-selection.js'
export { figureCardsFor } from './src/figure-cards.js'
export { figureCaption, figureGloss } from './src/gloss.js'
export { noteDetail } from './src/note-route.js'
// t72：旧题不再被贴任何状态，所以这里也不再导出过期判定相关的名字。
export {
  listQuizSets,
  readQuizSet,
  saveQuizSet,
} from './src/quizzes.js'
export {
  NoModelDraftError,
  listRevisions,
  modelDraft,
  modelDraftState,
  recordChange,
  recordCreate,
  revertToModelDraft,
} from './src/revisions.js'
export { SELECTION_EXPIRED_MESSAGE, SelectionExpiredError, createSelectionStore } from './src/selections.js'
export {
  createNote,
  deleteNote,
  deriveTitle,
  findNotes,
  listDueNotes,
  listTags,
  newNoteId,
  readNote,
  updateNote,
} from './src/notes.js'
export { estimateRun, runPipeline, splitPages } from './src/pipeline.js'
export { createToolDefinitions, registerTools, TOOL_NAMES } from './src/tools/index.js'
// Ingest layer (milestone 1, step 2): parse one book on demand, cache the text,
// register the path. The reader route in a later step calls `ingestMaterial`.
export { IngestError, detectFormat, ingestMaterial } from './src/ingest/index.js'
export { forgetMaterial, getMaterial, listMaterials, registerMaterial } from './src/ingest/registry.js'
