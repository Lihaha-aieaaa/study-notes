/**
 * Read saved questions or store questions supplied for the current note revision.
 *
 * @module study-notes/quiz-route
 */
import { badRequest, readJsonBody, sendJson, sendMethodNotAllowed, splitUrl } from './http.js'
import { readNote } from './notes.js'
import { buildQuestionCards, listQuizSets, saveQuizSet } from './quizzes.js'
import { findQuestion } from './questions.js'

/** Same-origin path of the quiz resource. */
export const QUIZ_PATH = '/study-notes/quiz'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: () => string }} deps
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createQuizHandler(deps) {
  const now = deps.now ?? (() => new Date().toISOString())

  return async function handleQuiz(req, res) {
    const { pathname, query } = splitUrl(req.url ?? '/')
    if (pathname !== QUIZ_PATH && pathname !== `${QUIZ_PATH}/`) {
      sendJson(res, 404, { ok: false, code: 'not-found' })
      return
    }
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        // t57：题目是可寻址实体，`?question=<id>` 直接取一道题（带回 note 的链接）。
        const questionId = String(query.get('question') ?? '').trim()
        if (questionId !== '') {
          const question = findQuestion(deps.db, questionId)
          if (question === null) {
            sendJson(res, 404, { ok: false, code: 'unknown-question', error: `没有这道题：${questionId}` })
            return
          }
          sendJson(res, 200, { ok: true, question })
          return
        }
        const noteId = String(query.get('noteId') ?? '').trim()
        if (noteId === '') throw badRequest('需要 noteId：哪一张笔记的题')
        const note = readNote(deps.db, noteId)
        if (note === undefined) {
          sendJson(res, 404, { ok: false, code: 'unknown-note', error: `没有这张笔记：${noteId}` })
          return
        }
        sendJson(res, 200, {
          ok: true,
          noteId,
          noteRev: note.rev ?? 1,
          sets: listQuizSets(deps.db, noteId),
        })
        return
      }

      if (req.method === 'POST') {
        const body = await readJsonBody(req)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          throw badRequest('expected a JSON object { noteId, questions }')
        }
        const noteId = String(body.noteId ?? '').trim()
        if (noteId === '') throw badRequest('需要 noteId：哪一张笔记的题')
        const note = readNote(deps.db, noteId)
        if (note === undefined) {
          sendJson(res, 404, { ok: false, code: 'unknown-note', error: `没有这张笔记：${noteId}` })
          return
        }
        const cards = buildQuestionCards(note, body.questions)
        const set = saveQuizSet(deps.db, {
          noteId,
          noteRev: note.rev ?? 1,
          cards,
          createdBy: 'user',
          now: now(),
        })
        sendJson(res, 200, {
          ok: true,
          set,
          noteRev: note.rev ?? 1,
        })
        return
      }

      sendMethodNotAllowed(res, ['GET', 'HEAD', 'POST'])
    } catch (error) {
      const status = Number(error?.statusCode) || 400
      sendJson(res, status, { ok: false, code: 'bad-request', error: String(error?.message ?? error) })
    }
  }
}
