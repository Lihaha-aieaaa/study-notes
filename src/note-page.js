/**
 * Server-rendered note page + the note's JSON projection.
 *
 * Why a page and not a GenUI card: "重开能看" means a URL the sidebar can frame
 * (the reader tab already frames Host-served pages), and a page survives a
 * reload with no client state at all. The GenUI half renders the *conversation*
 * answer; this page is the durable surface behind `study_note_open`.
 *
 * Everything is escaped by hand: the body is user/model text that may contain
 * `<`, `&`, or a pasted `<script>`, and this page is same-origin with the
 * Harness UI.
 *
 * @module study-notes/note-page
 */
import { figureUrl } from './assets.js'
import { describePages, describeSource } from './notes.js'

/** Same-origin path of one note (`/study-notes/note/<id>`); the prefix is the list JSON. */
export const NOTE_PATH = '/study-notes/note'

/**
 * URL of one note page.
 *
 * @param {string} id
 * @returns {string}
 */
export function noteUrl(id) {
  return `${NOTE_PATH}/${encodeURIComponent(id)}`
}

/**
 * Render one note as a standalone HTML page.
 *
 * @param {object} note Projected note (`notes.readNote`).
 * @param {{ today?: string }} [options]
 * @returns {string}
 */
export function renderNotePage(note, options = {}) {
  const images = note.images
    .map((ref) => figureUrl(ref))
    .filter((url) => url !== null)
  const tags = note.tags
    .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
    .join('')
  const where = describeSource({
    path: note.source.path,
    page: note.source.page,
    pageEnd: note.source.pageEnd,
  })
  const anchor = [
    note.source.path === null ? null : `<code>${escapeHtml(note.source.path)}</code>`,
    note.source.page === null ? null : `<span>${escapeHtml(describePages(note.source.page, note.source.pageEnd))}</span>`,
    note.source.paraStart === null
      ? null
      : `<span>§${note.source.paraStart}${note.source.paraEnd === null || note.source.paraEnd === note.source.paraStart ? '' : `–${note.source.paraEnd}`}</span>`,
  ]
    .filter((part) => part !== null)
    .join(' · ')

  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(note.title)} · 学习笔记</title>
    <style>
      :root {
        --sn-bg: var(--dsw-alias-bg-base, #ffffff);
        --sn-fg: var(--dsw-alias-label-primary, #1b1d22);
        --sn-muted: var(--dsw-alias-label-secondary, #6b7280);
        --sn-line: var(--dsw-alias-border-l2, #e3e5ea);
        --sn-accent: var(--dsw-alias-brand-primary, #4f6bff);
      }
      * { box-sizing: border-box; }
      body {
        margin: 0; padding: 22px 24px 60px; background: var(--sn-bg); color: var(--sn-fg);
        font: 15px/1.75 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
          "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      }
      main { max-width: 68ch; margin: 0 auto; }
      h1 { font-size: 20px; line-height: 1.4; margin: 0 0 10px; }
      .meta { color: var(--sn-muted); font-size: 12.5px; display: flex; flex-wrap: wrap; gap: 6px 10px; margin-bottom: 14px; }
      .meta code { font-size: 12px; }
      .tag { border: 1px solid var(--sn-line); border-radius: 999px; padding: 1px 9px; font-size: 12px; color: var(--sn-muted); }
      article p { margin: 0 0 14px; white-space: pre-wrap; }
      .placeholder { border: 1px dashed var(--sn-line); border-radius: 8px; padding: 10px 12px; color: var(--sn-muted); font-size: 13px; }
      figure { margin: 18px 0; }
      figure img { max-width: 100%; border: 1px solid var(--sn-line); border-radius: 8px; }
      figcaption { color: var(--sn-muted); font-size: 12.5px; margin-top: 6px; }
      footer { margin-top: 28px; padding-top: 12px; border-top: 1px solid var(--sn-line); color: var(--sn-muted); font-size: 12px; }
    </style>
  </head>
  <body>
    <main data-study-note="${escapeHtml(note.id)}">
      <h1>${escapeHtml(note.title)}</h1>
      <div class="meta">
        ${tags}
        ${where === '' ? '' : `<span>${escapeHtml(where)}</span>`}
        <span>${escapeHtml(options.today ?? note.updatedAt ?? '')}</span>
      </div>
      <article>
        ${renderBody(note.body)}
        ${(note.sources ?? []).filter((source) => source.materialId && source.page).map((source) =>
          `<a href="/study-notes/reader?${escapeHtml(new URLSearchParams({ material: source.materialId, page: String(source.page) }).toString())}">${escapeHtml(source.materialTitle ?? source.materialId)} · P.${source.page}</a>`
        ).join(' · ')}
        ${images.length === 0 ? '' : images.map((url, index) => `<figure><img src="${escapeHtml(url)}" alt="笔记配图 ${index + 1}" loading="lazy" /><figcaption>图 ${index + 1} · 来源：${escapeHtml(describeSource({ path: note.source.path, page: note.source.page, pageEnd: note.source.pageEnd }))}</figcaption></figure>`).join('\n        ')}
      </article>
      <footer>
        来源锚点：${anchor === '' ? '未记录' : anchor}<br />
        创建 ${escapeHtml(note.createdAt)} · 修改 ${escapeHtml(note.updatedAt)} · ${escapeHtml(note.id)}
      </footer>
    </main>
  </body>
</html>
`
}

/**
 * Body → paragraphs. `$...$` is left as text on purpose: this page has no
 * math renderer, and silently stripping the delimiters would be worse than
 * showing them.
 *
 * @param {string} body
 * @returns {string}
 */
function renderBody(body) {
  const blocks = String(body)
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block !== '')
  if (blocks.length === 0) return '<p class="placeholder">这张笔记没有正文。</p>'
  return blocks.map((block) => `<p>${escapeHtml(block)}</p>`).join('\n        ')
}

/**
 * Escape text for an HTML text node or a double-quoted attribute.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
