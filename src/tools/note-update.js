import { noteUrl } from '../note-page.js'
import { materialPayload } from '../material-api.js'
import { resolveNoteSources, updateNote } from '../notes.js'
import { defineTool } from './define.js'

export function createNoteUpdateTool(deps) {
  return defineTool({
    name: 'study_note_update',
    description: '用户明确要求把改动保存到原笔记时使用。先用 study_note_open 读当前或指定笔记，取 noteId、rev、正文，再只传要改的字段。正文字段接收修改后的完整文本，请保留用户没有要求改动的段落。sources 可填写完整的新来源列表（资料编号和页码），省略时保留，空列表清空。用户只要求口述修改意见时，先回复意见。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        noteId: { type: 'string', description: '要保存的原笔记编号，来自 study_note_open。' },
        rev: { type: 'integer', description: '刚读到的版本。若笔记已更新，请重新读取并重新合并用户要求的改动。' },
        body: { type: 'string', description: '修改后的完整笔记正文，包含讲解、推导与例子。' },
        title: { type: 'string', description: '用户要求修改时填写新标题。' },
        sources: {
          type: 'array',
          description: '修改来源时填写完整列表，新增时带上要保留的来源；省略保留，[] 清空。资料编号及页码来自已读取的材料。',
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              materialId: { type: 'string', description: '已登记资料的编号。' },
              page: { type: 'integer', description: '来源页码，从 1 开始。' },
              pageEnd: { type: 'integer', description: '结束页码，省略则同 page。' },
            },
            required: ['materialId', 'page'],
          },
        },
        tags: { type: 'array', items: { type: 'string' }, description: '用户要求修改时填写完整的新标签列表。' },
      },
      required: ['noteId', 'rev'],
    },
    execute(args) {
      const { noteId, rev, body, title, tags, sources } = args ?? {}
      if (typeof noteId !== 'string' || noteId.trim() === '') throw new Error('请先打开要修改的笔记。')
      if (!Number.isSafeInteger(rev) || rev < 1) throw new Error('请提供刚读到的笔记版本。')
      if ([body, title, tags, sources].every((value) => value === undefined)) throw new Error('请提供要修改的字段。')
      if (title !== undefined && !title.trim()) throw new Error('笔记标题不能为空。')
      const resolvedSources = sources === undefined ? undefined
        : resolveNoteSources(sources, (id) => materialPayload(deps.db, deps.paths, id))
      const note = updateNote(deps.db, noteId.trim(), { body, title, tags, sources: resolvedSources }, {
        actor: 'model',
        expectedRev: rev,
        now: deps.now?.(),
      })
      if (!note) throw new Error(`没有这张笔记（${noteId}）。`)
      return {
        ok: true, noteId: note.id, title: note.title, rev: note.rev,
        changed: note.revision?.changed ?? [], sources: note.sources, url: noteUrl(note.id),
      }
    },
    text(value) {
      const status = value.changed.length ? `已保存「${value.title}」` : `「${value.title}」的内容已一致`
      return `${status}（${value.noteId}）。`
    },
  })
}
