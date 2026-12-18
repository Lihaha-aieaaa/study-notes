/** Read practice context or store questions the model authored for one note. */
import { readNote, recordEvent } from '../notes.js'
import { buildQuestionCards, listQuizAngles, saveQuizSet } from '../quizzes.js'
import { defineTool } from './define.js'
import { previewGrades } from '../review-log.js'

export function createQuizStartTool(deps) {
  return defineTool({
    name: 'study_quiz_start',
    description:
      '用户要练习或复习时，按出题 skill 在对话中直接给题。只传 noteId 可读取这张笔记及已考角度；传 questions 可保存你实际写好的题。题型和题量按用户要求、材料和考察目标决定。返回ratingPreview的四档预计下次复习时间；评分卡必须显示每档的时间，不能只列档位。临到评分时用study_review_queue(noteId)刷新，按返回due/intervalDays显示，不自行猜间隔。',
    parameters: {
      type: 'object',
      required: ['noteId'],
      properties: {
        noteId: { type: 'string', description: '要考察的笔记编号。' },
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
    execute(args) {
      const noteId = String(args.noteId ?? '').trim()
      const note = readNote(deps.db, noteId)
      if (note === undefined) throw new Error(`没有这张笔记：${noteId}（先用 study_note_find 找到编号）`)

      const now = deps.now?.() ?? new Date().toISOString()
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
        return { ok: true, note: { id, title, body, tags, sources, images }, angles: listQuizAngles(deps.db, id), ...reviewTiming }
      }

      const cards = buildQuestionCards(note, args.questions)
      const set = saveQuizSet(deps.db, { noteId, noteRev: note.rev, cards, createdBy: 'model', now })
      recordEvent(deps.db, noteId, 'view', { actor: 'model', result: `quiz-round:${set.id}`, now })
      return { ok: true, roundId: set.id, questionCount: cards.length, ...reviewTiming }
    },
  })
}
