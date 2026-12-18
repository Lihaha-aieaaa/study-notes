/**
 * `study_pipeline_run` — 「把这本书跑完」/「这张 note 连图谱」.
 *
 * The automatic flow is itself a tool (design doc §4.13): visible, stoppable,
 * and re-runnable. One call does 摄取 → 切 note → 连图谱; the work itself lives
 * in `src/pipeline.js` so the tool stays a thin, testable shell.
 *
 * The estimate line is produced before a single note is written, handed to the
 * Host log, and repeated as the **first line** of the answer. There is no
 * confirmation gate — "它不卡在那儿等批准，接着跑".
 *
 * @module study-notes/tools/pipeline-run
 */
import {
  DEFAULT_MAX_NOTES,
  DEFAULT_TARGET_CHARS,
  MAX_TARGET_CHARS,
  MIN_TARGET_CHARS,
  PipelineError,
  runPipeline,
} from '../pipeline.js'
import { FIGURE_REGRESSION_SENTENCE } from '../figure-warning.js'
import { defineTool } from './define.js'

/**
 * @param {{
 *   db: import('node:sqlite').DatabaseSync,
 *   paths: ReturnType<typeof import('../paths.js').layout>,
 *   log?: (line: string) => void,
 *   now?: () => string,
 * }} deps
 * @returns {object}
 */
export function createPipelineRunTool(deps) {
  return defineTool({
    name: 'study_pipeline_run',
    description:
      '仅用于用户明确要求按页保存原文的批量摘录。整理学习笔记时先读资料，按 note 规范写出完整正文，再用 study_note_create 的 body 和 sources 保存。此工具按页保存资料文字并连图谱，同一本资料重复跑会跳过已有摘录。',
    parameters: {
      type: 'object',
      properties: {
        materialId: { type: 'string', description: '已登记资料的编号；与 path 二选一。' },
        path: { type: 'string', description: '资料的绝对路径；没登记过会先登记（只存路径与哈希，不复制）。' },
        targetChars: {
          type: 'integer',
          default: DEFAULT_TARGET_CHARS,
          description: `一张 note 大约多少字（${MIN_TARGET_CHARS}–${MAX_TARGET_CHARS}，默认 ${DEFAULT_TARGET_CHARS}）。`,
        },
        maxNotes: {
          type: 'integer',
          default: DEFAULT_MAX_NOTES,
          description: `安全上限（默认 ${DEFAULT_MAX_NOTES}），不是目标：目标是这一章做完。`,
        },
        linkGraph: { type: 'boolean', default: true, description: '是否连图谱（顺序边 + 标签边）。默认是。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          estimateLine: { type: 'string' },
          estimate: { type: 'object', additionalProperties: true },
          figures: { type: 'object', additionalProperties: true },
          material: { type: 'object', additionalProperties: true },
          notes: { type: 'object', additionalProperties: true },
          graph: { type: 'object', additionalProperties: true },
        },
      },
    },
    text: renderRun,
    presentCall() {
      return {
        card: 'generic',
        kind: 'read',
        title: '把这本书跑完',
        content: [{ type: 'text', text: '先估算张数与花费，然后直接开始摄取 → 切 note → 连图谱。' }],
      }
    },
    execute(args) {
      const lines = []
      const log = deps.log ?? (() => {})
      try {
        const result = runPipeline(deps.db, deps.paths, {
          materialId: args.materialId,
          path: args.path,
          targetChars: args.targetChars,
          maxNotes: args.maxNotes,
          linkGraph: args.linkGraph,
          now: deps.now?.(),
          log(line) {
            lines.push(line)
            log(line)
          },
        })
        return { ok: true, estimateLine: result.estimate.line, estimate: result.estimate, ...result }
      } catch (error) {
        if (error instanceof PipelineError) throw new Error(error.message)
        throw error
      }
    },
  })
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderRun(value) {
  const estimateLine = value.estimateLine ?? value.estimate?.line ?? ''
  const lines = [estimateLine, '']
  lines.push(
    `${value.material.title}（${value.material.pageCount} ${value.material.unit === 'page' ? '页' : '个单元'}）· 新建 ${value.notes.created} 张 note${value.notes.skipped === 0 ? '' : `，跳过 ${value.notes.skipped} 张（已存在）`}`,
  )
  // Regression alarm, not a statement about the current ingest layer: figure
  // numbers are book-unique as of t10 — `materializeFigures()` owns the one
  // running counter for PDF/PPTX/EPUB — so `figures.collision` must always be
  // false. This branch only fires if that invariant regresses (two pages' labels
  // collide on one file again); a note would then show the wrong diagram while
  // looking perfectly healthy, and this line is the only place the model (and the
  // user reading the tool result) would hear about it.
  //
  // Anchored by symbol, never by line number: the counter lives in
  // `materializeFigures()` (src/ingest/index.js) and the audit that produces
  // `collision` is `auditFigures()` (src/figures.js). Both names are stable;
  // line numbers drift with every edit above them.
  if (value.figures?.collision === true) {
    // One wording for the whole plugin: the sentence lives in
    // `src/figure-warning.js` so this alert and the guard test cannot drift apart.
    lines.push(FIGURE_REGRESSION_SENTENCE(
      `${value.figures.extracted} 张图只有 ${value.figures.distinctLabels} 个不同文件`,
    ))
  }
  if (value.graph.edges > 0) {
    lines.push(`连图谱：新增 ${value.graph.edges} 条边（顺序 ${value.graph.sequence} 条 + 标签组 ${value.graph.tags.filter((tag) => tag.linked).length} 组）`)
  }
  return lines.join('\n')
}
