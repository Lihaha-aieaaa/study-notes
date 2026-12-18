/**
 * Save a written study note, with optional source anchors or a selected excerpt.
 * Source locators are independent of the editable body. Range requests retain
 * their existing preview and batch behavior.
 * @module study-notes/tools/note-create
 */
import { figureRef } from '../assets.js'
import { materialPayload } from '../material-api.js'
import { createNote, describePages, describeSource, readNote, resolveNoteParts, resolveNoteSources } from '../notes.js'
import { noteUrl } from '../note-page.js'
import { defineTool } from './define.js'
import { locateQuote, normalizeForMatch, pageParagraphs } from '../quote-locate.js'

/** Hard cap for one split: a "把这章切成 200 张" request is a mistake. */
export const MAX_PARTS = 20

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, paths: object, selections: any, now?: () => string }} deps
 * @returns {object} Registry-ready tool definition.
 */
export function createNoteCreateTool(deps) {
  return defineTool({
    name: 'study_note_create',
    description:
      '保存用户要求的学习笔记。body 写完整的讲解正文，按 note 写作规范组织概念、推导和例子；sources 可给资料编号和页码，多份资料共用同一正文。根据对话写笔记可直接给 body。用户明确要求保存原文选段时用 selectionId。已有笔记用 study_note_update。旧的 range/parts 支持按来源批量建笔记，每张可给 body。',
    parameters: {
      type: 'object',
      properties: {
        knowledgePoint: {
          type: 'string',
          description: '这次切分属于哪个知识点，例如「法拉第电磁感应定律」。库里没有就自动建；每张也可以在自己的 part 里覆盖。',
        },
        selectionId: {
          type: 'string',
          description: '框选来源：选区编号（阅读页框选后由 /study-notes/selection 返回，形如 s-1a2b3c4d5e6f）。省略则用当前活动选区。',
        },
        materialId: {
          type: 'string',
          description: 'range 来源：资料编号（16 位十六进制）。给了它就不要再给 selectionId。',
        },
        body: {
          type: 'string',
          description: '完整的学习笔记正文，直接写整理后的讲解、推导和例子。只有用户要求摘录时才照抄原文。',
        },
        sources: {
          type: 'array',
          description: '正文参考的资料及页码，可附多个来源。对话笔记可省略。',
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
        parts: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              materialId: { type: 'string', description: '合并为一张 note 时填写这一段的资料编号；旧的切分模式不填写。' },
              body: { type: 'string', description: '批量建笔记时，这一张完整的讲解正文。' },
              para: { type: 'integer', description: '合并模式可用：页内段号（1 起）。' },
              quote: { type: 'string', description: '这一张对应的原文片段（会逐字核对；至少 4 个非空白字符）。' },
              title: { type: 'string', description: '这一张的标题；省略时用知识点 + 定位到的页码/段落。' },
              page: { type: 'integer', description: '页码范围起点（1 起）。省略则整本里找。' },
              pageEnd: { type: 'integer', description: '页码范围终点；省略等于 page。' },
              paraStart: { type: 'integer', description: '段落起点（页内 1 起，仅单页范围时可用）。' },
              paraEnd: { type: 'integer', description: '段落终点；省略等于 paraStart。' },
              knowledgePoint: { type: 'string', description: '这一张单独的知识点；省略用顶层的。' },
            },
            required: ['quote'],
          },
          description: `顶层 materialId 对应切分清单（最多 ${MAX_PARTS} 张），每个 part 自带 materialId 时对应同一张 note 的多个引文段。`,
        },
        title: {
          type: 'string',
          description: '单张的标题（框选或多段合并）。省略时用知识点名当标题。',
        },
        push: {
          type: 'boolean',
          default: true,
          description: '是否立刻排进推送队列（默认是）。false 表示只存档、不排期。',
        },
        confirm: {
          type: 'boolean',
          default: false,
          description: 'range 来源专用：默认 false = 只返回切分清单不落库（先说后建）；true = 真的落库（用户已确认，或拆分足够好直接建）。',
        },
      },
      required: ['knowledgePoint'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          created: { type: 'number' },
          verified: { type: 'boolean' },
          message: { type: 'string' },
          notes: { type: 'array', items: { type: 'object', additionalProperties: true } },
          plan: { type: 'array', items: { type: 'object', additionalProperties: true } },
          material: { type: 'object', additionalProperties: true },
          // Single-source compatibility (selection path and a one-part range).
          noteId: { type: 'string' },
          title: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          chars: { type: 'number' },
          source: { type: 'object', additionalProperties: true },
          images: { type: 'array', items: { type: 'object', additionalProperties: true } },
          push: { type: 'object', additionalProperties: true },
          url: { type: 'string' },
        },
      },
    },
    text: renderCreated,
    presentCall(args) {
      const parts = Array.isArray(args?.parts) ? args.parts : []
      const combined = hasPartMaterial(parts)
      return {
        card: 'generic',
        kind: 'write',
        title: args?.body ? '保存学习笔记' : combined ? '合并来源建一张 note' : parts.length > 0 ? `按范围建 ${parts.length} 张 note` : '建一张 note',
        content: [{
          type: 'text',
          text: args?.body ? `知识点：${String(args?.knowledgePoint ?? '')} · 保存整理后的正文` : parts.length > 0
            ? (args?.confirm === true ? '按引文定位后直接落库，每张会读回核对。' : '先定位核对引文，给出切分清单，不落库。')
            : `知识点：${String(args?.knowledgePoint ?? '')} · 正文取当前选区`,
        }],
      }
    },
    execute(args) {
      const knowledgePoint = String(args.knowledgePoint ?? '').trim()
      if (knowledgePoint === '') throw new Error('knowledgePoint 不能为空：告诉我这段属于哪个知识点')
      const materialId = nonEmpty(args.materialId)
      const parts = Array.isArray(args.parts) ? args.parts : []
      if (args.body !== undefined && (typeof args.body !== 'string' || !args.body.trim())) throw new Error('笔记正文不能为空。')
      const selectionId = nonEmpty(args.selectionId)
      if (args.sources !== undefined && (args.body === undefined || materialId !== null || parts.length > 0 || selectionId !== null)) {
        throw new Error('用 body 和 sources 保存带资料来源的笔记。')
      }
      if (materialId === null && parts.length === 0 && args.body !== undefined && selectionId === null) {
        return createWrittenNote(deps, args, knowledgePoint)
      }
      if (materialId === null && parts.length === 0) return createFromSelection(deps, args, knowledgePoint)
      if (selectionId !== null) throw new Error('选区来源（selectionId）与引文 parts 二选一')
      if (hasPartMaterial(parts)) {
        if (materialId !== null) throw new Error('合并多段引文时只给各段的 materialId，省略顶层 materialId')
        return createCombinedNote(deps, args, knowledgePoint, parts)
      }
      if (materialId === null) throw new Error('引文需要 materialId：切分时给顶层，合并时每段都给')
      if (parts.length === 0) throw new Error('range 来源需要 parts：每张一条引文片段（quote）')
      if (parts.length > MAX_PARTS) throw new Error(`一次最多切 ${MAX_PARTS} 张，你给了 ${parts.length} 张`)
      if (parts.length > 1 && args.body !== undefined) throw new Error('批量建笔记请把正文分别放在 parts[].body。')
      return createFromRange(deps, args, { knowledgePoint, materialId, parts })
    },
  })
}

function createWrittenNote(deps, args, knowledgePoint) {
  const sources = resolveNoteSources(args.sources ?? [], (id) => materialPayload(deps.db, deps.paths, id))
  const note = createNote(deps.db, {
    title: nonEmpty(args.title) ?? knowledgePoint,
    body: args.body,
    sources,
    source: sources[0],
    tags: [knowledgePoint],
    origin: 'model',
    push: args.push !== false,
    now: deps.now?.(),
  })
  const summary = summarize(note)
  return { ok: true, action: 'create', created: 1, verified: true, message: '已保存笔记。', ...summary, notes: [summary] }
}

function hasPartMaterial(parts) {
  return parts.some((part) => part !== null && typeof part === 'object' && Object.hasOwn(part, 'materialId'))
}

function createCombinedNote(deps, args, knowledgePoint, parts) {
  const loadMaterial = (id) => materialPayload(deps.db, deps.paths, id)
  const title = nonEmpty(args.title) ?? knowledgePoint
  if (args.confirm !== true) {
    return {
      ok: true,
      action: 'preview',
      created: 0,
      verified: true,
      message: '已核对引文，确认后合并为一张 note。',
      plan: [{ index: 1, title, parts: resolveNoteParts(parts, loadMaterial), body: args.body }],
      notes: [],
    }
  }
  const note = createNote(deps.db, {
    title,
    parts,
    body: args.body,
    tags: [knowledgePoint],
    origin: 'model',
    push: args.push !== false,
    now: deps.now?.(),
  }, { loadMaterial })
  const { quote, ...summary } = summarize(note)
  return {
    ok: true,
    action: 'create',
    created: 1,
    verified: note.parts.length === parts.length,
    message: `已将 ${note.parts.length} 段引文合成一张 note。`,
    ...summary,
    notes: [{ ...summary, parts: note.parts }],
  }
}

/**
 * The original path: read the live selection.
 *
 * Kept immediate (no preview): the user already framed the exact text in the
 * reader, so there is nothing to describe back before writing.
 *
 * @param {{ db: any, selections: any, now?: () => string }} deps
 * @param {any} args
 * @param {string} knowledgePoint
 * @returns {object}
 */
function createFromSelection(deps, args, knowledgePoint) {
  // Throws SelectionExpiredError('选区已失效，请重新框选') when there is no live
  // selection — never a cached body, never a guess.
  const selection = deps.selections.require(args.selectionId)
  const note = createNote(deps.db, {
    // Keep the knowledge-point title independent of the selected text.
    title: typeof args.title === 'string' && args.title.trim() !== '' ? args.title : knowledgePoint,
    body: args.body ?? selection.text,
    tags: [knowledgePoint],
    images: selection.images.map((image) => image.ref),
    source: {
      path: selection.path,
      page: selection.page,
      pageEnd: selection.pageEnd,
      materialId: selection.materialId,
      paraStart: selection.paraStart,
      paraEnd: selection.paraEnd,
      selectionId: selection.id,
      quote: selection.text,
    },
    origin: 'model',
    push: args.push !== false,
    now: deps.now?.(),
  })
  return {
    ok: true,
    action: 'create',
    created: 1,
    verified: true,
    message: '已建 1 张 note（来源：框选）。',
    notes: [summarize(note, { quote: selection.text, where: describePages(note.source.page, note.source.pageEnd) })],
    // Single-source fields, unchanged since t3 (callers and tests rely on them).
    noteId: note.id,
    title: note.title,
    tags: note.tags,
    chars: note.body.length,
    source: sourceOf(note),
    images: imagesOf(note),
    push: pushOf(note),
    url: noteUrl(note.id),
  }
}

/**
 * The new path: locate every quote, then either describe the split or write it.
 *
 * @param {{ db: any, paths: any, now?: () => string }} deps
 * @param {any} args
 * @param {{ knowledgePoint: string, materialId: string, parts: any[] }} input
 * @returns {object}
 */
function createFromRange(deps, args, input) {
  const payload = materialPayload(deps.db, deps.paths, input.materialId)
  if (payload.ok !== true) {
    throw new Error(`打不开这份资料：${payload.error ?? payload.code ?? '未知原因'}（materialId=${input.materialId}）`)
  }
  const pages = payload.pages ?? []
  const materialTitle = payload.material?.title ?? input.materialId

  const resolved = []
  for (const [offset, part] of input.parts.entries()) {
    const index = offset + 1
    if (part?.body !== undefined && (typeof part.body !== 'string' || !part.body.trim())) throw new Error(`第 ${index} 张的正文不能为空。`)
    const quote = typeof part?.quote === 'string' ? part.quote : ''
    if (quote.trim() === '') throw new Error(`第 ${index} 张没给引文（quote）：range 来源必须靠引文定位`)
    const located = locateQuote(pages, {
      quote,
      page: part.page,
      pageEnd: part.pageEnd,
      paraStart: part.paraStart,
      paraEnd: part.paraEnd,
    })
    if (located.ok !== true) {
      throw new Error(`第 ${index} 张（引文「${preview(quote)}」）定位失败：${located.message}`)
    }
    const ownKnowledgePoint = nonEmpty(part.knowledgePoint) ?? input.knowledgePoint
    resolved.push({
      index,
      quote,
      where: located.where,
      page: located.page,
      pageEnd: located.pageEnd,
      paraStart: located.paraStart,
      paraEnd: located.paraEnd,
      body: part.body ?? args.body ?? located.body,
      sourceBody: located.body,
      chars: located.chars,
      knowledgePoint: ownKnowledgePoint,
      title: nonEmpty(part.title) ?? `${ownKnowledgePoint} · ${located.where}`,
    })
  }

  // Two descriptions may not resolve to the same paragraphs: that is a split the
  // model got wrong, and silently writing two identical notes would hide it.
  for (let i = 0; i < resolved.length; i += 1) {
    for (let j = i + 1; j < resolved.length; j += 1) {
      const a = resolved[i]
      const b = resolved[j]
      if (a.page === b.page && a.pageEnd === b.pageEnd && a.paraStart === b.paraStart && a.paraEnd === b.paraEnd) {
        throw new Error(`第 ${a.index} 张和第 ${b.index} 张定位到了同一段（${a.where}）：切分清单里有重复，先改再建`)
      }
    }
  }

  const plan = resolved.map((part) => ({
    index: part.index,
    title: part.title,
    knowledgePoint: part.knowledgePoint,
    quote: part.quote,
    where: part.where,
    page: part.page,
    pageEnd: part.pageEnd,
    paraStart: part.paraStart,
    paraEnd: part.paraEnd,
    chars: part.chars,
    bodyPreview: preview(part.body),
    quoteVerified: normalizeForMatch(part.sourceBody).includes(normalizeForMatch(part.quote)),
  }))

  if (args.confirm !== true) {
    // 先说后建: nothing is written here. The caller shows this list, the user
    // nods, and the same arguments come back with confirm: true.
    return {
      ok: true,
      action: 'preview',
      created: 0,
      verified: plan.every((entry) => entry.quoteVerified),
      message: `切分清单 ${plan.length} 张（还没落库）：确认后我会按这份清单建，改动请直接调参数。`,
      plan,
      notes: [],
      material: { id: input.materialId, title: materialTitle },
    }
  }

  const created = []
  for (const part of resolved) {
    const note = createNote(deps.db, {
      title: part.title,
      body: part.body,
      tags: [part.knowledgePoint],
      images: figuresForWholePage(pages, part),
      source: {
        path: payload.material?.path ?? null,
        page: part.page,
        pageEnd: part.pageEnd,
        materialId: input.materialId,
        paraStart: part.paraStart,
        paraEnd: part.paraEnd,
        selectionId: null,
      },
      origin: 'model',
      push: args.push !== false,
      now: deps.now?.(),
    })
    // Verify the saved body and source anchor independently.
    const stored = readNote(deps.db, note.id)
    const verified = stored !== undefined
      && stored.source.materialId === input.materialId
      && stored.source.page === part.page
      && stored.source.pageEnd === part.pageEnd
      && stored.source.paraStart === part.paraStart
      && stored.source.paraEnd === part.paraEnd
      && stored.body === part.body
    created.push({ note, verified, quote: part.quote, where: part.where })
  }

  const notes = created.map((entry) => summarize(entry.note, {
    quote: entry.quote,
    where: entry.where,
    verified: entry.verified,
  }))
  const allVerified = created.every((entry) => entry.verified)
  const first = notes[0]
  return {
    ok: true,
    action: 'create',
    created: notes.length,
    verified: allVerified,
    message: allVerified
      ? `已按清单建 ${notes.length} 张 note（引文逐张核对过，来源与定位都记下了）。`
      : `已建 ${notes.length} 张，但读回核对没全过：${created.filter((entry) => !entry.verified).map((entry) => entry.note.id).join('、')}。请打开核对。`,
    notes,
    plan,
    material: { id: input.materialId, title: materialTitle },
    // Compatibility for a single-part call.
    ...(notes.length === 1
      ? {
          noteId: first.noteId,
          title: first.title,
          tags: first.tags,
          chars: first.chars,
          source: first.source,
          images: first.images,
          push: first.push,
          url: first.url,
        }
      : {}),
  }
}

/**
 * Figures for a part, only when the part is exactly one whole page.
 *
 * Why not per paragraph: the material payload carries each page's figures but
 * not each figure's offset, so "which figure belongs to this sentence" is not
 * knowable — attaching the page's figures to a half-page note would be a guess.
 *
 * @param {any[]} pages Material payload pages.
 * @param {{ page: number, pageEnd: number, paraStart: number, paraEnd: number }} part
 * @returns {string[]} Figure references (`<materialId>/fig-001.jpg`).
 */
function figuresForWholePage(pages, part) {
  if (part.page !== part.pageEnd) return []
  const page = pages.find((entry) => entry.index === part.page)
  if (page === undefined) return []
  const paragraphs = pageParagraphs(page.text)
  if (paragraphs.length === 0) return []
  if (part.paraStart !== 1 || part.paraEnd !== paragraphs[paragraphs.length - 1].index) return []
  return (page.images ?? [])
    .filter((image) => image.ok === true && typeof image.url === 'string')
    .map((image) => figureRef(image.url))
    .filter((ref) => ref !== null)
}

/**
 * One note, shaped identically for both sources.
 *
 * @param {any} note Projected note.
 * @param {{ quote?: string, where?: string, verified?: boolean }} [extra]
 * @returns {object}
 */
function summarize(note, extra = {}) {
  return {
    noteId: note.id,
    title: note.title,
    tags: note.tags,
    chars: note.body.length,
    source: sourceOf(note),
    quote: extra.quote ?? note.body,
    where: extra.where ?? describePages(note.source.page, note.source.pageEnd),
    quoteVerified: extra.verified ?? true,
    images: imagesOf(note),
    push: pushOf(note),
    url: noteUrl(note.id),
  }
}

/**
 * @param {any} note
 * @returns {object}
 */
function sourceOf(note) {
  return {
    page: note.source.page,
    pageEnd: note.source.pageEnd,
    paraStart: note.source.paraStart,
    paraEnd: note.source.paraEnd,
    path: note.source.path,
    materialId: note.source.materialId,
    selectionId: note.source.selectionId,
    label: describeSource({ path: note.source.path, page: note.source.page, pageEnd: note.source.pageEnd }),
  }
}

/**
 * @param {any} note
 * @returns {{ ref: string, url: string }[]}
 */
function imagesOf(note) {
  return note.images.map((ref) => ({ ref, url: `/study-notes/assets/${ref}` }))
}

/**
 * @param {any} note
 * @returns {{ scheduled: boolean, due: string|null, preset: string|null }}
 */
function pushOf(note) {
  return { scheduled: note.review.due !== null, due: note.review.due, preset: note.review.preset }
}

/**
 * @param {unknown} value
 * @returns {string|null}
 */
function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/**
 * Short one-line preview for messages (never used as stored text).
 *
 * @param {string} text
 * @returns {string}
 */
function preview(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length <= 40 ? flat : `${flat.slice(0, 40)}…`
}

/**
 * @param {any} value
 * @returns {string}
 */
function renderCreated(value) {
  if (value?.ok !== true) return '没有建成 note。'
  if (value.action === 'preview') {
    const lines = [value.message ?? '切分清单：', '']
    for (const entry of value.plan ?? []) {
      lines.push(`${entry.index}. ${entry.title}`)
      if (Array.isArray(entry.parts)) {
        for (const part of entry.parts) {
          lines.push(`   ${part.materialId} · ${describePages(part.page, part.pageEnd)} · ${preview(part.quote)}`)
        }
        if (entry.body) lines.push(`   正文：${preview(entry.body)}`)
        continue
      }
      lines.push(`   范围：${entry.where} · ${entry.chars} 字`)
      lines.push(`   引文：${preview(entry.quote)}${entry.quoteVerified ? '' : '（⚠ 核不上原文）'}`)
    }
    return lines.join('\n')
  }
  const lines = [value.message ?? '']
  for (const note of value.notes ?? []) {
    const shape = [note.chars > 0 ? `${note.chars} 字` : '', note.images.length > 0 ? `${note.images.length} 张图` : '']
      .filter(Boolean)
      .join(' + ')
    lines.push('')
    lines.push(`- ${note.title}（${note.noteId}）${note.where ? ` · ${note.where}` : ''}${shape === '' ? '' : ` · ${shape}`}`)
    if (Array.isArray(note.parts)) lines.push(`  引文：${note.parts.length} 段`)
    else lines.push(`  引文：${preview(note.quote)}`)
    lines.push(`  打开：${note.url}`)
  }
  return lines.join('\n')
}
