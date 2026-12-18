/**
 * `study_note_open` — 「打开关于 XX 的笔记」.
 *
 * Opens **one** note by id (the model gets ids from `study_note_find`, or
 * already has one from `study_note_create`). It does not search, does not
 * quiz, and does not edit: it returns the page URL the sidebar frames, plus the
 * note itself so the conversation can render it without a second round trip.
 * An explicit request can also reveal the note in the current session sidebar.
 *
 * Opening is recorded as a `view` event with `actor: 'model'`, because "谁改的 /
 * 谁看的" is what the later judgement of a note (and of the writing skill) reads
 * from (§4.12.2).
 *
 * @module study-notes/tools/note-open
 */
import { figureCardsFor } from '../figure-cards.js'
import { describePages, describeSource, readNote, recordEvent } from '../notes.js'
import { noteUrl } from '../note-page.js'
import { defineTool } from './define.js'

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, now?: () => string }} deps
 * @returns {object}
 */
export function createNoteOpenTool(deps) {
  return defineTool({
    name: 'study_note_open',
    description:
      '读取一张笔记的正文、来源、配图和当前版本。用户说「打开某张笔记」或「在侧栏给我看」时传 showInSidebar=true，只有 sidebar.ok 为 true 才说侧栏已打开。用户指当前屏幕上那张时省略 noteId，按本轮发消息时打开的笔记读取。用户点名其他笔记时先用 study_note_find 确定编号。要把内容写回原笔记时，使用返回的 noteId 和 rev 调用 study_note_update。',
    parameters: {
      type: 'object',
      properties: {
        noteId: { type: 'string', description: '笔记编号。用户指发消息时正在看的那张时可省略。' },
        showInSidebar: { type: 'boolean', description: '用户明确要求打开笔记时设为 true。只读或编辑准备时省略。' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          noteId: { type: 'string' },
          title: { type: 'string' },
          body: { type: 'string' },
          rev: { type: 'integer' },
          tags: { type: 'array', items: { type: 'string' } },
          source: { type: 'object', additionalProperties: true },
          images: { type: 'array', items: { type: 'object', additionalProperties: true } },
          figures: { type: 'array', items: { type: 'object', additionalProperties: true } },
          sidebar: { type: 'object', additionalProperties: true },
          url: { type: 'string' },
        },
      },
    },
    text: renderOpened,
    async execute(args, exec) {
      let noteId = String(args?.noteId ?? '').trim()
      if (!noteId) {
        const current = deps.noteContext?.forTurn(exec?.agent?.session)
        if (current?.ambiguous) throw new Error('发消息时打开了多张笔记，请说明笔记标题。')
        if (!current?.noteId) throw new Error('发消息时没有可定位的当前笔记，请说明笔记标题。')
        noteId = current.noteId
      }
      const note = readNote(deps.db, noteId)
      if (note === undefined) {
        throw new Error(`没有这张笔记：${noteId}（先用 study_note_find 找到编号）`)
      }
      recordEvent(deps.db, note.id, 'view', { actor: 'model', result: 'tool:study_note_open', now: deps.now?.() })
      const sessionId = exec?.agent?.session?.header?.id
      let sidebar
      if (args?.showInSidebar === true) {
        sidebar = sessionId && deps.requestNoteOpen
          ? await deps.requestNoteOpen(sessionId, { noteId: note.id, title: note.title }, exec?.signal)
          : { ok: false, code: 'unavailable' }
      }
      return {
        ok: true,
        ...(sidebar === undefined ? {} : { sidebar }),
        noteId: note.id,
        title: note.title,
        body: note.body,
        sources: note.sources,
        rev: note.rev,
        tags: note.tags,
        source: {
          ...note.source,
          label: describeSource({ path: note.source.path, page: note.source.page, pageEnd: note.source.pageEnd }),
          pages: describePages(note.source.page, note.source.pageEnd),
        },
        images: note.images.map((ref) => ({ ref, url: `/study-notes/assets/${ref}` })),
        // Ready-to-emit GenUI `image` blocks: the URL is the plugin's own
        // route (never a file path or data: URL), the caption is 书名 · P.n,
        // and the gloss says where that sentence came from (src/gloss.js).
        figures: figureCardsFor(deps.db, deps.paths, note).map((figure) => ({
          ref: figure.ref,
          url: figure.url,
          caption: figure.caption,
          gloss: figure.gloss,
          glossSource: figure.glossSource,
          genui: { type: 'image', src: figure.url, alt: '资料图', caption: figure.caption },
        })),
        url: noteUrl(note.id),
      }
    },
  })
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderOpened(value) {
  const pages = value.source.pages === '' ? '' : ` · ${value.source.pages}`
  const status = value.sidebar?.ok ? '已在侧栏打开' : '已读取'
  const lines = [`${status}「${value.title}」（${value.noteId}，第 ${value.rev} 版）${pages}`, '', value.body]
  if (value.sidebar?.ok === false) {
    lines.push('', value.sidebar.code === 'unsaved-note'
      ? '侧栏有未保存的笔记，请先保存再打开。'
      : '侧栏未确认打开这张笔记。')
  }
  for (const figure of value.figures ?? []) {
    lines.push('', `配图：${figure.caption}`, `这张图在讲什么：${figure.gloss}`, `地址：${figure.url}`)
  }
  lines.push('', `地址：${value.url}`)
  return lines.join('\n')
}
