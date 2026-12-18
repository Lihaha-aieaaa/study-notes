/**
 * `study_note_find` — 「找一下我关于 XX 的笔记」.
 *
 * A search tool and nothing else: it returns candidates with their ids, so the
 * next call can be `study_note_open` (or `study_quiz_start`). It never opens
 * anything by itself — one tool, one action (§4.13 principle 3).
 *
 * @module study-notes/tools/note-find
 */
import { DEFAULT_FIND_LIMIT, MAX_FIND_LIMIT, describePages, searchNotes } from '../notes.js'
import { noteUrl } from '../note-page.js'
import { defineTool } from './define.js'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync }} deps
 * @returns {object}
 */
export function createNoteFindTool(deps) {
  return defineTool({
    name: 'study_note_find',
    description:
      '按标题、正文或知识点标签检索已有的 note，返回候选列表（含 noteId 与打开地址）。只检索、不打开；要打开用 study_note_open。两种条件同时给时会取交集。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '标题或正文里的关键词，例如「法拉第」。' },
        tag: { type: 'string', description: '知识点标签精确匹配，例如「天体物理」。' },
        limit: {
          type: 'integer',
          default: DEFAULT_FIND_LIMIT,
          description: `最多返回几张（默认 ${DEFAULT_FIND_LIMIT}，上限 ${MAX_FIND_LIMIT}）。`,
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          count: { type: 'number' },
          returned: { type: 'number' },
          total: { type: 'number' },
          truncated: { type: 'boolean' },
          notes: { type: 'array', items: { type: 'object', additionalProperties: true } },
        },
      },
    },
    text: renderFound,
    execute(args) {
      // t67：检索下沉 SQL 并**两个数分开报**——`total` 是命中总数，`returned` 是这次给的条数。
      // 只给一个 count 的话，「2000 张里命中了 5 张」和「命中 5 张、只显示了 5 张中的一部分」
      // 看起来一模一样。
      const page = searchNotes(deps.db, {
        query: args.query,
        tag: args.tag,
        limit: args.limit,
      })
      const notes = page.notes
      return {
        ok: true,
        count: notes.length,
        returned: page.returned,
        total: page.total,
        truncated: page.truncated,
        summary: page.note,
        notes: notes.map((note) => ({
          noteId: note.id,
          title: note.title,
          tags: note.tags,
          source: description(note),
          updatedAt: note.updatedAt,
          url: noteUrl(note.id),
        })),
      }
    },
  })
}

/**
 * @param {any} note
 * @returns {string}
 */
function description(note) {
  const where = describePages(note.source.page, note.source.pageEnd)
  const file = note.source.path === null ? '' : note.source.path.split(/[\\/]/).pop() ?? ''
  return [file, where].filter((part) => part !== '').join(' · ')
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderFound(value) {
  if (value.count === 0) return '库里没有匹配的 note。'
  // 第一行就报「命中多少 / 这次显示多少」，不让人以为看到的就是全部。
  const lines = [value.truncated === true ? `命中 ${value.total} 张，显示 ${value.returned} 张（` + value.summary + '）：' : `找到 ${value.count} 张 note：`]
  for (const note of value.notes) {
    const tags = note.tags.length === 0 ? '' : ` · ${note.tags.join('、')}`
    lines.push(`- ${note.title}（${note.noteId}）${note.source === '' ? '' : ` · ${note.source}`}${tags}`)
  }
  return lines.join('\n')
}
