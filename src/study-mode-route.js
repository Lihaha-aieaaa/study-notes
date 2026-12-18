/**
 * 学习模式的 HTTP 面（t63）：读/写「本会话」的开关，并给出这段注入的字数读数。
 *
 *   GET  /study-notes/study-mode?session=<id>   → 该会话的开关 + 学科 + 注入读数
 *   PUT  /study-notes/study-mode                → { sessionId, enabled?, subject? }
 *
 * 只按**会话 id** 存（`<数据目录>/study-mode.json`），不碰宿主配置、不建 preset。
 * 界面只读这里的数字（字数 / 是否截断 / 截断到第几行），不自己猜。
 *
 * @module study-notes/study-mode-route
 */
import { badRequest, readJsonBody, sendJson, sendMethodNotAllowed, splitUrl } from './http.js'
import { SKILL_SUBJECTS, SKILL_MAX_CHARS, injectionForSession, normalizeSubject } from './study-mode.js'

/** Same-origin path of the study-mode resource. */
export const STUDY_MODE_PATH = '/study-notes/study-mode'

/**
 * @param {{
 *   store: ReturnType<typeof import('./study-mode.js').createStudyModeStore>,
 *   skillsDir: string,
 *   readFile?: (file: string) => string,
 * }} deps
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createStudyModeHandler(deps) {
  return async function handleStudyMode(req, res) {
    const { pathname, query } = splitUrl(req.url ?? '/')
    if (pathname !== STUDY_MODE_PATH && pathname !== `${STUDY_MODE_PATH}/`) {
      sendJson(res, 404, { ok: false, code: 'not-found' })
      return
    }
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const sessionId = String(query.get('session') ?? '').trim()
        if (sessionId === '') throw badRequest('需要 session：学习模式按会话存')
        const { mode, injection } = injectionForSession({
          store: deps.store,
          skillsDir: deps.skillsDir,
          sessionId,
          readFile: deps.readFile,
        })
        sendJson(res, 200, {
          ok: true,
          sessionId,
          mode,
          subjects: SKILL_SUBJECTS.map((subject) => ({ id: subject.id, label: subject.label })),
          maxChars: SKILL_MAX_CHARS,
          injection: {
            enabled: injection.enabled,
            chars: injection.chars,
            truncated: injection.truncated,
            cutAt: injection.cutAt,
            cutLine: injection.cutLine,
            // 界面只显示前 200 字做预览；正文由工具/导出取。
            preview: injection.text.slice(0, 200),
            note: injection.note,
            pieces: injection.pieces,
          },
        })
        return
      }

      if (req.method === 'PUT' || req.method === 'POST') {
        const body = await readJsonBody(req)
        if (body === null || typeof body !== 'object' || Array.isArray(body)) {
          throw badRequest('expected a JSON object { sessionId, enabled?, subject? }')
        }
        const sessionId = String(body.sessionId ?? '').trim()
        if (sessionId === '') throw badRequest('需要 sessionId：学习模式按会话存')
        if (body.subject !== undefined && normalizeSubject(body.subject) !== String(body.subject).trim()) {
          throw badRequest(`subject 只能是 ${SKILL_SUBJECTS.map((subject) => subject.id).join(' / ')}`)
        }
        deps.store.set(sessionId, {
          enabled: body.enabled === undefined ? undefined : body.enabled === true,
          subject: body.subject,
        })
        const { mode, injection } = injectionForSession({
          store: deps.store,
          skillsDir: deps.skillsDir,
          sessionId,
          readFile: deps.readFile,
        })
        sendJson(res, 200, {
          ok: true,
          sessionId,
          mode,
          maxChars: SKILL_MAX_CHARS,
          injection: {
            enabled: injection.enabled,
            chars: injection.chars,
            truncated: injection.truncated,
            cutAt: injection.cutAt,
            cutLine: injection.cutLine,
            preview: injection.text.slice(0, 200),
            note: injection.note,
          },
        })
        return
      }

      sendMethodNotAllowed(res, ['GET', 'HEAD', 'PUT'])
    } catch (error) {
      sendJson(res, error?.statusCode ?? 400, { ok: false, code: error?.code ?? 'bad-request', error: error?.message ?? String(error) })
    }
  }
}
