/**
 * Figure cards for a note: the join between `notes.images` (references only)
 * and the material the note came from (page, caption, gloss, URL).
 *
 * A note stores figure **references** (`<materialId>/fig-001.jpg`), never a
 * path or a URL — see `src/assets.js`. Turning those into something the UI and
 * the GenUI `image` component can render needs three facts the note does not
 * carry: the book's title, the page the figure sits on, and the page sentence
 * that says what it is about. All three come from the material payload, which
 * is already cached after the first parse.
 *
 * Regression guard (README §7.9): figure numbers are book-unique as of
 * 2026-11-08 (`materializeFigures()` renumbers with one counter across the
 * book), so a label normally names exactly one page. This module still *reports*
 * which page it matched (`pageSource`) instead of assuming the mapping is exact,
 * because a card that silently points at the wrong page is worse than one that
 * admits it:
 *  - `note-source`: the label was found on the note's own page — trustworthy;
 *  - `first-match`: it was only found on another page — the note's anchor and
 *    the label disagree (or numbering regressed to per-page), so the card says
 *    which page it actually used.
 *
 * @module study-notes/figure-cards
 */
import { figureUrl } from './assets.js'
import { figureCaption } from './gloss.js'
import { materialPayload } from './material-api.js'

/**
 * Cards for every figure a note references.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof import('./paths.js').layout>} paths
 * @param {{ images: string[], source: { materialId: string|null, page: number|null, pageEnd: number|null } }} note
 * @returns {object[]}
 */
export function figureCardsFor(db, paths, note) {
  const refs = Array.isArray(note.images) ? note.images : []
  if (refs.length === 0) return []
  const wanted = []
  for (const ref of refs) {
    const url = figureUrl(ref)
    if (url === null) continue
    wanted.push({ ref, url })
  }
  if (wanted.length === 0) return []

  const materialId = typeof note.source?.materialId === 'string' ? note.source.materialId : null
  if (materialId === null) {
    // A note can carry figure references without the registry row (the file was
    // forgotten). The image still has a URL; the caption falls back to the note.
    return wanted.map((entry) => ({
      ref: entry.ref,
      url: entry.url,
      page: note.source?.page ?? null,
      caption: figureCaption({ title: null, page: note.source?.page ?? null }),
      gloss: '这张图是从原始资料里抽出来的，但资料登记已经被删掉了，查不到它出自哪一页。',
      glossSource: 'none',
      pageSource: 'none',
      collision: false,
    }))
  }

  const payload = materialPayload(db, paths, materialId)
  if (!payload.ok) {
    return wanted.map((entry) => ({
      ref: entry.ref,
      url: entry.url,
      page: note.source?.page ?? null,
      caption: figureCaption({ title: null, page: note.source?.page ?? null }),
      gloss: `资料现在打不开（${payload.error}），只能看图本身。`,
      glossSource: 'none',
      pageSource: 'none',
      collision: false,
    }))
  }

  const bookTitle = payload.material?.title ?? null
  const notePage = typeof note.source?.page === 'number' ? note.source.page : null
  /** @type {Map<string, { page: number, caption: string, gloss: string, glossSource: string }[]>} */
  const byLabel = new Map()
  for (const page of payload.pages ?? []) {
    for (const image of page.images ?? []) {
      if (image.ok !== true) continue
      const list = byLabel.get(image.label) ?? []
      list.push({
        page: page.index,
        caption: image.caption ?? figureCaption({ title: bookTitle, page: page.index }),
        gloss: image.gloss ?? '',
        glossSource: image.glossSource ?? 'none',
      })
      byLabel.set(image.label, list)
    }
  }

  return wanted.map((entry) => {
    const label = labelOf(entry.ref)
    const matches = byLabel.get(label) ?? []
    const onNotePage = notePage === null ? undefined : matches.find((match) => match.page === notePage)
    const match = onNotePage ?? matches[0]
    if (match === undefined) {
      return {
        ref: entry.ref,
        url: entry.url,
        page: notePage,
        caption: figureCaption({ title: bookTitle, page: notePage }),
        gloss: '这张图在解析结果里找不到对应页（可能是缓存被清过），只能看图本身。',
        glossSource: 'none',
        pageSource: 'none',
        collision: false,
      }
    }
    return {
      ref: entry.ref,
      url: entry.url,
      page: match.page,
      caption: match.caption,
      gloss: match.gloss,
      glossSource: match.glossSource,
      pageSource: onNotePage === undefined ? 'first-match' : 'note-source',
      collision: matches.length > 1,
    }
  })
}

/**
 * `fig-001` out of `<materialId>/fig-001.jpg`.
 *
 * @param {string} ref
 * @returns {string}
 */
function labelOf(ref) {
  const file = String(ref).split('/').pop() ?? ''
  const dot = file.lastIndexOf('.')
  return dot === -1 ? file : file.slice(0, dot)
}
