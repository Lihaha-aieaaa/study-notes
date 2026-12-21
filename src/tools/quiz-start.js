/** Read practice context or store questions the model authored for one note. */
import { readNote, readPracticeGaps, recordEvent, updatePracticeGaps } from '../notes.js'
import { buildQuestionCards, listQuizAngles, saveQuizSet } from '../quizzes.js'
import { quizLinks } from '../study-links.js'
import { defineTool } from './define.js'
import { confirmExercise } from '../fire.js'
import { previewGrades } from '../review-log.js'

export function createQuizStartTool(deps) {
  return defineTool({
    name: 'study_quiz_start',
    description:
      'FIRe 合考对完答案后，用 fire 逐题请本人点选独立完成的关联步骤。主考笔记另行自评。'
      + '用户要练习或复习时，按出题 skill 在对话中直接给题。只传 noteId 可读取这张笔记及已考角度。优先换情境复查 pending 中未独立完成的步骤。批改时用 followUp.add 记下具体卡点，用 followUp.resolved 移除经独立完成或用户纠正的编号。只记步骤，不存答案，不改排期。学习模式下随附直接相连的笔记标题和关系依据，仅作选题线索。需要判断组合时按出题篇先做关联分析。传 questions 可保存你实际写好的题。题型和题量按用户要求、材料和考察目标决定。返回ratingPreview的四档预计下次复习时间；评分卡必须显示每档的时间，不能只列档位。临到评分时用study_review_queue(noteId)刷新，按返回due/intervalDays显示，不自行猜间隔。',
    parameters: {
      type: 'object',
      required: ['noteId'],
      properties: {
        noteId: { type: 'string', description: '要考察的笔记编号。' },
        followUp: {
          type: 'object',
          description: '可选。答后单独更新本笔记的待复查步骤，不与 questions 合用。',
          properties: {
            add: { type: 'array', items: { type: 'string' }, description: '简短的待练能力，沿用已有表述，不含答案。' },
            resolved: { type: 'array', items: { type: 'integer' }, description: '本笔记 pending 中已独立验证或被用户撤销的 id。' },
          },
        },
        fire: {
          type: 'array',
          description: '只在展示本题解答后单独传。逐张读关联笔记，核对全部独立考点。只列到期关联项，主考点用外层 noteId。本人点选整张覆盖才暂缓，保留原 FSRS。不能替人确认。',
          items: {
            type: 'object', required: ['noteId', 'steps', 'remaining'],
            properties: {
              noteId: { type: 'string', description: '关联笔记编号。' },
              steps: { type: 'array', items: { type: 'string' }, description: '本题实际要求独立做的步骤。只写短的能力描述。' },
              remaining: { type: 'array', items: { type: 'string' }, description: '还没考到、已给、提示过、做错、可能绕过或覆盖不确定的部分。确信整张都考到才能传空数组。' },
            },
          },
        },
        questions: {
          type: 'array',
          description: '要保存的完整题目。只读取出题材料时省略。',
          items: {
            type: 'object',
            required: ['kind', 'prompt', 'answer'],
            properties: {
              kind: { type: 'string', description: '实际考察角度，按出题 skill 填写。' },
              prompt: { type: 'string', description: '完整题干，含作答需要的条件或选项。' },
              answer: { type: 'string', description: '参考答案和必要的解析。' },
              hint: { type: 'string', description: '这道题需要时可附提示。' },
            },
          },
        },
      },
    },
    text(value) {
      return JSON.stringify(value)
    },
    execute(args, exec) {
      const noteId = String(args.noteId ?? '').trim()
      const note = readNote(deps.db, noteId)
      if (note === undefined) throw new Error(`没有这张笔记：${noteId}（先用 study_note_find 找到编号）`)

      if (args.fire !== undefined) {
        if (args.questions !== undefined || args.followUp !== undefined) throw new Error('请单独确认本题覆盖。')
        return confirmExercise(deps, note, args.fire, exec)
      }
      const now = deps.now?.() ?? new Date().toISOString()
      if (args.followUp !== undefined) {
        if (args.questions !== undefined) throw new Error('保存题目和更新复查步骤请分开调用。')
        return { ok: true, noteId, pending: updatePracticeGaps(deps.db, noteId, args.followUp, now) }
      }
      // Scheduling failures must be visible without hiding the source material.
      // The model can still teach; it must not invent an unavailable interval.
      let reviewTiming
      try {
        const ratingPreview = previewGrades(deps.db, noteId, now)
        reviewTiming = { ratingPreview }
      } catch (error) {
        reviewTiming = { ratingPreview: null, ratingPreviewError: { code: error.code ?? 'preview-unavailable', message: String(error.message ?? error) } }
      }
      if (args.questions === undefined) {
        const { id, title, body, tags, sources, images } = note
        const sessionId = exec?.agent?.session?.header?.id
        const pending = readPracticeGaps(deps.db, id)
        const links = sessionId && deps.studyMode?.store.get(sessionId).enabled ? quizLinks(deps.db, id) : []
        return {
          ok: true, note: { id, title, body, tags, sources, images }, angles: listQuizAngles(deps.db, id),
          ...(pending.length ? { pending } : {}),
          ...(links.length ? { links } : {}), ...reviewTiming,
        }
      }

      const cards = buildQuestionCards(note, args.questions)
      const set = saveQuizSet(deps.db, { noteId, noteRev: note.rev, cards, createdBy: 'model', now })
      recordEvent(deps.db, noteId, 'view', { actor: 'model', result: `quiz-round:${set.id}`, now })
      return { ok: true, roundId: set.id, questionCount: cards.length, ...reviewTiming }
    },
  })
}
