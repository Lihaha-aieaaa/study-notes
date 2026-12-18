/**
 * `study_skill_text` — 把「本会话的学习模式」注入的 skill 文本交给模型（t63）。
 *
 * 宿主上下文只提示按任务取篇；本工具负责读取目录或指定篇及个人规则。关闭时返回空串
 * 并说明「本会话没开学习模式」。**只有这一个入口**，别在别处拼 skill 文本。
 *
 * @module study-notes/tools/study-skill
 */
import { injectionForSession, PREFERENCE_SKILLS, SKILL_SKELETONS, readSkillPart } from '../study-mode.js'
import { defineTool } from './define.js'

/**
 * @param {{
 *   store: ReturnType<typeof import('../study-mode.js').createStudyModeStore>,
 *   skillsDir: string,
 *   readFile?: (file: string) => string,
 *   skillFeedback?: { rules: (skill: string) => { rule: string }[] },
 * }} deps
 * @returns {object}
 */
export function createStudySkillTool(deps) {
  return defineTool({
    name: 'study_skill_text',
    description:
      '取「本会话学习模式」的 skill 内容。**不给 part 时返回技能目录**（每篇各一行：什么时候用 + 怎么取全文，'
      + '加三条跨篇硬红线）——目录只有几百字，看到哪条规矩要用，再按篇名取全文。'
      + '给 part 则返回那一篇的全文：explain（讲解）/ sprint（按题精讲课件）/ quiz（出题）/ split（拆分）/ graph（图谱）/ subject（当前学科的补充）。'
      + '学习模式关闭时返回空串（普通编程会话不受影响），此时不要照着 skill 办事。'
      + '单篇超过上限时会给出实际字数与截断位置，不会静默截断。'
      + '讲解、出题、拆分篇的全文附上用户已采纳的各条长期规则；通用学习习惯用 study_explanation_feedback 按主题直接增改并回报编号。'
      + '工具自动识别当前会话。',
    parameters: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: '仅供没有会话上下文的调用方指定会话。' },
        part: {
          type: 'string',
          enum: [...SKILL_SKELETONS.map(({ id }) => id), 'subject'],
          description: '要取哪一篇的全文；不给就回技能目录。subject = 当前学科的补充。',
        },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          enabled: { type: 'boolean' },
          subject: { type: 'string' },
          chars: { type: 'integer' },
          truncated: { type: 'boolean' },
          cutAt: { type: 'integer', description: '第几个字处截断；-1 表示没截断。' },
          cutLine: { type: 'integer', description: '第几行处截断；-1 表示没截断。' },
          text: { type: 'string' },
          note: { type: 'string' },
          part: { type: 'string' },
          availableParts: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    text: (value) => {
      if (value?.enabled === false) return value?.note ?? '学习模式关闭：不注入任何 skill。'
      if (value?.part !== '') {
        return `${value.note}\n\n${value.truncated ? '（下面是截断后的内容）\n\n' : ''}${value.text}`
      }
      const names = Array.isArray(value?.availableParts) && value.availableParts.length > 0
        ? `\n\n可取全文的篇名：${value.availableParts.join(' / ')}`
        : ''
      return `${value.note}\n\n${value.text}${names}`
    },
    execute(args, exec) {
      const sessionId = String(exec?.agent?.session?.header?.id ?? args?.sessionId ?? '')
      const { mode, injection } = injectionForSession({
        store: deps.store,
        skillsDir: deps.skillsDir,
        sessionId,
        readFile: deps.readFile,
      })
      const enabled = injection.enabled
      const availableParts = (injection.parts ?? []).map((part) => part.takes)
      const part = typeof args?.part === 'string' ? args.part.trim() : ''

      if (!enabled) {
        return {
          enabled: false,
          subject: injection.subject,
          subjectLabel: injection.subjectLabel,
          part: part === '' ? '' : part,
          chars: 0,
          truncated: false,
          cutAt: -1,
          cutLine: -1,
          text: '',
          availableParts,
          note: '本会话没开学习模式：注入为空。要开就在阅读器设置里打开「本会话：学习模式」。',
        }
      }

      if (part === '') {
        // 只给目录：几百字，看清哪条规矩要用再取全文。
        return {
          enabled: true,
          subject: injection.subject,
          subjectLabel: injection.subjectLabel,
          part: '',
          chars: injection.chars,
          truncated: injection.truncated,
          cutAt: -1,
          cutLine: -1,
          text: injection.text,
          availableParts,
          note: injection.note,
        }
      }

      const preferenceSkill = part === 'sprint' ? 'explain' : part
      const preferences = PREFERENCE_SKILLS.includes(preferenceSkill) ? deps.skillFeedback?.rules(preferenceSkill, mode.subject) : undefined
      const read = readSkillPart({
        part,
        subject: injection.subject,
        skillsDir: deps.skillsDir,
        readFile: deps.readFile,
        preferences,
        includeGroup: PREFERENCE_SKILLS.includes(preferenceSkill),
      })
      return {
        enabled: true,
        subject: injection.subject,
        subjectLabel: injection.subjectLabel,
        part,
        chars: read.chars,
        truncated: read.truncated,
        cutAt: -1,
        cutLine: -1,
        text: read.text,
        availableParts,
        note: read.note,
        ...(read.readReceipt ? { readReceipt: read.readReceipt } : {}),
      }
    },
  })
}
