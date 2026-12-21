/**
 * The model-facing tools, registered as one unit.
 *
 * Six of them are design doc §4.13. The seventh, `study_material_order`, comes
 * from the user's 2026-11-08 ordering decision ("顺序靠标签，不靠解析文档结构"):
 * it edits the explicit material position, which is data the §4.13 list had no
 * tool for. Adding it is a design change, recorded here and in the README —
 * not a detail.
 *
 * Registration seam: `ctx.tools.register(definition)` on the Host's tools
 * service (`@deepseek-ai/dsh-tools`, `register()` ~lib/index.js:2974), exactly
 * the call `apply()` makes — the definitions themselves are built by
 * `src/tools/define.js` with no dependency on that package.
 *
 * One tool does one thing (§4.13 principle 3). The list below is the whole
 * surface; if a seventh tool ever appears it is a design change, not a detail.
 *
 * @module study-notes/tools
 */
import { createMaterialOrderTool } from './material-order.js'

/**
 * 没注入 `skillsDir` 时的默认位置：插件根下的 `skills/`（相对这个模块解析）。
 * 单测与只读调用因此也拿得到真实 skill 文本，而不是一个空目录。
 */
const DEFAULT_SKILLS_DIR = new URL('../../skills/', import.meta.url).pathname
import { createExplanationFeedbackTool } from './explanation-feedback.js'
import { createExportMdTool } from './export-md.js'
import { createMemoryStudyModeStore, readSkillPart } from '../study-mode.js'
import { createStudySkillTool } from './study-skill.js'
import { createGraphEdgeTool } from './graph-edge.js'
import { createGraphFocusTool } from './graph-focus.js'
import { createSetLanguageTool } from './set-language.js'
import { createParamsTool } from './params.js'
import { createReviewQueueTool } from './review-queue.js'
import { createReviewRecordTool } from './review-record.js'
import { createNoteCreateTool } from './note-create.js'
import { createNoteDeleteTool } from './note-delete.js'
import { createNoteFindTool } from './note-find.js'
import { createNoteOpenTool } from './note-open.js'
import { createNoteUpdateTool } from './note-update.js'
import { createPipelineRunTool } from './pipeline-run.js'
import { mountNextQuiz } from './quiz-next.js'
import { createQuizStartTool } from './quiz-start.js'
import { createSourceOpenTool } from './source-open.js'
import { createSourceRelinkTool } from './source-relink.js'

/** Every tool name this plugin registers: §4.13's six, then the ordering tool. */
export const TOOL_NAMES = Object.freeze([
  'study_note_create',
  'study_note_find',
  'study_note_open',
  'study_note_update',
  // t119：删 note（两步：先回读标题问确认，再 confirmed=true 才删）。
  'study_note_delete',
  'study_quiz_start',
  'study_source_open',
  'study_source_relink',
  'study_pipeline_run',
  'study_material_order',
  // t29: the FSRS review loop (queue / record / params). Time is injected by the
  // Host, so none of these has a "current time" parameter.
  'study_review_queue',
  'study_review_record',
  'study_params',
  // t46: typed edges the model can edit (relation / evidence / batch undo).
  'study_graph_edge',
  // t56: read-only markdown export for Obsidian.
  'study_export_md',
  // t63: the study-mode skill text (empty when the session has it off).
  'study_skill_text',
  'study_set_language',
  'study_graph_focus',
  'study_explanation_feedback',
])

/**
 * @typedef {object} ToolDeps
 * @property {import('node:sqlite').DatabaseSync} db
 * @property {ReturnType<typeof import('../paths.js').layout>} paths
 * @property {ReturnType<typeof import('../selections.js').createSelectionStore>} selections
 * @property {(proposal: {from: string, to: string, evidence: string}, exec: object) => Promise<boolean>} [confirmPrerequisite]
 * @property {(question: object, exec: object) => Promise<object|undefined>} [askFire]
 * @property {(language: string) => Promise<boolean>} [setLanguage]
 * @property {(sessionId: string, scope: object, signal?: AbortSignal) => Promise<object>} [requestGraphFocus]
 * @property {ReturnType<typeof import('../explanation-feedback.js').createExplanationFeedbackStore>} [explanationFeedback]
 * @property {(sessionId: string, note: {noteId: string, title: string}, signal?: AbortSignal) => Promise<object>} [requestNoteOpen]
 * @property {ReturnType<typeof import('../note-context-route.js').createNoteContext>} [noteContext]
 * @property {() => string} [now]
 * @property {(line: string) => void} [log]
 */

/**
 * Build every definition for one Host instance.
 *
 * Pure: it closes over `deps` and touches no service. That is what lets the
 * tests build them against a temp database without a running Host.
 *
 * @param {ToolDeps} deps
 * @returns {object[]}
 */
export function createToolDefinitions(deps, queue = createReviewQueueTool(deps)) {
  const studyMode = deps.studyMode ?? {
    store: createMemoryStudyModeStore(),
    skillsDir: deps.skillsDir ?? DEFAULT_SKILLS_DIR,
  }
  return [
    createNoteCreateTool(deps),
    createNoteFindTool(deps),
    createNoteOpenTool(deps),
    createNoteUpdateTool(deps),
    createNoteDeleteTool(deps),
    createQuizStartTool(deps),
    createSourceOpenTool(deps),
    createSourceRelinkTool(deps),
    createPipelineRunTool(deps),
    createMaterialOrderTool(deps),
    queue,
    createReviewRecordTool(deps),
    createParamsTool(deps),
    createGraphEdgeTool(deps),
    createExportMdTool(deps),
    // 学习模式没接线时（单测 / 只读调用）用内存版：默认关闭，注入为空，
    // 仍然是**一个**工具定义——不因为少一个依赖就在注册表里消失。
    createStudySkillTool({ ...studyMode, db: deps.db, skillFeedback: deps.explanationFeedback }),
    createSetLanguageTool(deps.setLanguage),
    createGraphFocusTool(deps.requestGraphFocus, deps.db),
    createExplanationFeedbackTool(deps.explanationFeedback, (part) => readSkillPart({
      part,
      skillsDir: studyMode.skillsDir,
      readFile: studyMode.readFile,
    }).chars, (sessionId) => studyMode.store.get(sessionId).subject),
  ]
}

/**
 * Register all tools on the Host tools service.
 *
 * Returns one disposer that unregisters every tool in reverse order, so the
 * fiber's dispose (HMR reload, profile change) leaves no stale tool behind.
 *
 * @param {{ tools: { register(definition: object): () => void } }} ctx
 * @param {ToolDeps} deps
 * @returns {() => void}
 */
export function registerTools(ctx, deps) {
  async function askFire(question, exec) {
    const service = ctx.get?.('userQuestions')
    if (!service?.ask || !exec?.agent || exec.signal?.aborted) return
    try {
      const result = await service.ask({
        questions: [question], agent: exec.agent, signal: exec.signal, wait: { callId: exec.callId },
      })
      return result?.answers?.find(a => a.id === question.id)
    } catch (error) {
      if (['NO_PROVIDER', 'ASK_ABORTED', 'DELEGATED_CALLER', 'CALLER_NOT_LIVE'].includes(error?.code)) return
      throw error
    }
  }
  // t59：任何工具调用成功后都把闲置清理推后（只有一个 setTimeout，重排不堆叠）。
  // 读工具也 touch 无害——清理只删「5 分钟没动过」的无引用文件。
  const queue = createReviewQueueTool(deps)
  const definitions = createToolDefinitions({ ...deps, askFire }, queue).map((definition) => {
    if (typeof deps.gc?.afterWrite !== 'function') return definition
    const execute = definition.execute
    return {
      ...definition,
      async execute(args, exec) {
        const value = await execute(args, exec)
        deps.gc.afterWrite()
        return value
      },
    }
  })
  const disposers = definitions.map((definition) => ctx.tools.register(definition))
  disposers.push(mountNextQuiz(ctx, deps, scope => queue.execute({ scope })))
  return () => {
    for (const dispose of disposers.slice().reverse()) {
      try {
        dispose()
      } catch {
        // Already unregistered (double dispose after a reload) — nothing to do.
      }
    }
  }
}
