/**
 * `study_review_record` — 「这张我答出来了/又忘了」，记一笔并当场核对.
 *
 * Append-only: the only write it performs is `recordGrade()`, which appends one
 * `review_log` event and moves that one note's schedule in the same transaction.
 * It cannot rewrite history (the ledger table refuses UPDATE/DELETE at the
 * database level) and it cannot change parameters.
 *
 * The review instant comes from the Host (`deps.now()`); the parameter schema
 * has no time field, so a model cannot back-date or forward-date a review.
 *
 * @module study-notes/tools/review-record
 */
import { GRADE_LABELS, statesEqual } from '../fsrs.js'
import { currentVersion, getParams, getReviewEvent, readStates, recordCorrection, recordGrade } from '../review-log.js'

/** 没有显式确认时的拒绝文案（t68：评分只认显式动作，对话里的描述不算）。 */
export const NO_CONFIRMATION_MESSAGE =
  '评分只认显式动作：先把「我记成 X，对吗」说给用户，等他说「就这个」或点了按钮，再带 confirmed=true 记录。'
  + '对话里的「还行」「但是……」只是解释，不落库。'
import { defineTool } from './define.js'
import { humanDue } from './review-queue.js'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: () => string }} deps
 * @returns {object}
 */
export function createReviewRecordTool(deps) {
  return defineTool({
    name: 'study_review_record',
    description:
      '记一次复习：给 noteId 和评分（1=忘了 / 2=勉强 / 3=会了 / 4=太简单），只追加一条复习事件并重算这一张的排期，然后读回核对。'
      // 这一句只在 NO_CONFIRMATION_MESSAGE 里写一次，工具描述直接引用它（口径单源）。
      + NO_CONFIRMATION_MESSAGE
      + '**记错了可以更正**：把被更正那条事件的 eventId 传进 corrects，会**追加**一条更正事件（旧行保留、不删不改），'
      + '只更正被指向的那次评分，其他日内复习仍各算一次；回复里会说清「已从 X 改为 Y」。'
      + '成功后必须在给用户的回复中明确显示nextDueText及nextDue对应的具体下次复习时间；更正也一样。不要只说已记录，不要让用户去侧栏查看。'
      + '时间由宿主注入，参数里没有时间字段；改写历史、改参数都不在这个工具里。',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: '哪一张笔记（编号来自 study_note_find / study_review_queue）。' },
        grade: {
          type: 'integer',
          enum: [1, 2, 3, 4],
          description: '1=忘了、2=勉强、3=会了、4=太简单（四级，没有第五级）。',
        },
        confirmed: {
          type: 'boolean',
          description: '必填 true：用户已确认过复述给他的评分（没确认就别记，规则见工具说明）。',
        },
        corrects: {
          type: 'integer',
          description: '要更正的那条复习事件 id（来自上一次记录的 eventId）。给了它就走更正：追加一条，不删旧行。',
        },
      },
      required: ['noteId', 'grade', 'confirmed'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          verified: { type: 'boolean' },
          noteId: { type: 'string' },
          grade: { type: 'number' },
          gradeLabel: { type: 'string' },
          at: { type: 'string' },
          paramsVersion: { type: 'string' },
          eventId: { type: 'number' },
          before: { type: 'object', additionalProperties: true },
          after: { type: 'object', additionalProperties: true },
          nextDue: { type: 'string' },
          nextDueText: { type: 'string' },
          corrected: { type: 'boolean' },
          corrects: { type: 'integer', description: '被改正的事件 id；0 表示这次不是更正。' },
          previousGrade: { type: 'number', description: '更正前的评分；0 表示不是更正。' },
          message: { type: 'string' },
        },
      },
    },
    text(value) {
      if (value?.ok !== true) return '没有记上这次复习。'
      return [
        `已记录：${value.gradeLabel}（${value.grade}）· ${value.noteId}`,
        `时间 ${value.at}（宿主注入）· 参数版本 ${value.paramsVersion}`,
        value.message,
        `下次复习：${value.nextDueText ?? '未排期'}（${value.nextDue ?? ''}）`,
        value.verified ? '读回核对通过（事件已在流水里，锚点与排期一致）。' : '⚠ 读回核对不一致，请查看复习流水。',
      ].join('\n')
    },
    execute(args) {
      const noteId = String(args.noteId ?? '').trim()
      if (noteId === '') throw new Error('noteId 不能为空：哪一张笔记')
      const grade = Math.trunc(Number(args.grade))
      // t68：评分只认显式动作。没有 confirmed=true 就不写库——用户"还没说完"的时候
      // 最容易被第一句话带偏，这一条是硬闸门，不是提示。
      if (args.confirmed !== true) {
        const error = new Error(NO_CONFIRMATION_MESSAGE)
        error.code = 'needs-confirmation'
        throw error
      }
      const at = deps.now?.() ?? new Date().toISOString()
      const corrects = Number.isFinite(Number(args.corrects)) && Number(args.corrects) > 0
        ? Math.trunc(Number(args.corrects))
        : null

      // recordGrade validates grade/note and appends inside one transaction;
      // recordCorrection appends a *correction* against an existing event.
      const recorded = corrects === null
        ? recordGrade(deps.db, { noteId, grade, at })
        : recordCorrection(deps.db, { eventId: corrects, noteId, grade })
      const version = recorded.event.paramsVersion ?? currentVersion(deps.db) ?? ''

      // Read back: the appended event must exist for this note, and
      // the row must now equal what the event says it produced.
      const last = getReviewEvent(deps.db, recorded.event.id)
      const state = readStates(deps.db).get(noteId)
      const params = getParams(deps.db, version)
      const verified = last !== undefined
        && Number(last.id) === Number(recorded.event.id)
        && last.at === (corrects === null ? at : recorded.event.at)
        && Number(last.grade) === grade
        && last.paramsVersion === version
        && state !== undefined
        && statesEqual({ ...state, lastReviewAt: null }, { ...recorded.state, lastReviewAt: null })

      return {
        ok: true,
        verified,
        noteId,
        grade,
        gradeLabel: GRADE_LABELS[grade] ?? String(grade),
        at,
        paramsVersion: version,
        eventId: Number(recorded.event.id),
        before: recorded.event.stateBefore,
        after: recorded.state,
        nextDue: recorded.state.due,
        // t118：同一件事说两遍——人话给用户看，原始时间戳留给排查。
        nextDueText: humanDue(recorded.state.due ?? '', at).text,
        corrected: corrects !== null,
        // 输出 schema 的子集没有 null：0 表示「不是更正 / 没有上一个评分」。
        corrects: corrects ?? 0,
        previousGrade: recorded.corrected?.grade ?? 0,
        message: verified
          ? (corrects === null
            ? `记下了：${GRADE_LABELS[grade]}，下次 ${humanDue(recorded.state.due ?? '', at).text}`
              + `（原始时间 ${recorded.state.due}；${params?.label ?? version}）。`
            : `已从 ${GRADE_LABELS[recorded.corrected.grade] ?? recorded.corrected.grade} 改为 ${GRADE_LABELS[grade]}，`
              + `排期按更正后重算：下次 ${humanDue(recorded.state.due ?? '', at).text}`
              + `（原始时间 ${recorded.state.due}）。旧那条保留可查（没有删改历史）。`)
          : '写入后读回与预期不一致，请核对复习流水；没有回滚这次写入（历史只追加）。',
      }
    },
  })
}
