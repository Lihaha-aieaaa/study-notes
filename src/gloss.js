/**
 * One line saying what a figure is about — derived from the page's own text.
 *
 * Why not a model: the plugin has no model call of its own, and inventing an
 * interpretation would be worse than admitting where the line came from. So the
 * sentence is **quoted from the page around the figure**, and every carrier of
 * it says so (`glossSource: 'page-text'`). When the page has no usable text
 * (a scanned page is all `[图]`), the line says exactly that instead of
 * pretending.
 *
 * @module study-notes/gloss
 */

/** Longest gloss we keep before trimming at a clause boundary. */
export const GLOSS_MAX_CHARS = 48

/** Words that mark the sentence a textbook explains a figure with. */
const CUE = /(如图|图|由图|观察|可以看出|定义|定理|公式|函数|方程|解得|证明|所以|因此|即|注意|规律|示意)/

/**
 * One gloss for one figure on one page.
 *
 * @param {string} pageText The page's extracted text (placeholders included).
 * @param {{ ordinal?: number }} [options] Which figure on the page (0-based).
 * @returns {{ gloss: string, glossSource: 'page-text'|'none' }}
 */
export function figureGloss(pageText, options = {}) {
  const text = clean(pageText)
  if (text === '') {
    return {
      gloss: '这一页没有抽到文字（可能是扫描页），只能看图本身。',
      glossSource: 'none',
    }
  }
  // Only Chinese prose makes a useful gloss. A cover page's text is often
  // pinyin or a decorative header (`!"#$%&'()*`, `SHUXUE`) — quoting that as
  // "what this figure is about" would be noise dressed as explanation.
  const all = splitSentences(text)
  // Prefer Chinese prose; fall back to a sentence-shaped Latin line (a book in
  // English is still a book). A decorative header of upper-case pinyin
  // (`SHUXUE YIWU JIAOYU`) is neither: quoting it as "what this figure is
  // about" would be noise dressed as explanation.
  const chinese = all.filter((sentence) => cjkCount(sentence) >= 6)
  const sentences = chinese.length > 0 ? chinese : all.filter(isSentenceLike)
  if (sentences.length === 0) {
    return {
      gloss: '这一页没有抽到可读的中文说明（可能是封面或扫描页），只能看图本身。',
      glossSource: 'none',
    }
  }
  const ordinal = Number.isFinite(Number(options.ordinal)) ? Math.max(0, Math.trunc(Number(options.ordinal))) : 0
  // Prefer a sentence that talks about a figure; spread successive figures on
  // one page over successive sentences instead of repeating the same line.
  const cued = sentences.filter((sentence) => CUE.test(sentence))
  const pool = cued.length > 0 ? cued : sentences
  const picked = pool[ordinal % pool.length]
  return { gloss: trimTo(picked, GLOSS_MAX_CHARS), glossSource: 'page-text' }
}

/**
 * `书名 · P.42` — the caption every figure card carries.
 *
 * @param {{ title?: string|null, page?: number|null }} source
 * @returns {string}
 */
export function figureCaption(source) {
  const book = typeof source.title === 'string' && source.title !== '' ? source.title : '资料'
  if (source.page === null || source.page === undefined) return book
  return `${book} · P.${source.page}`
}

/**
 * A Latin line that reads like a sentence rather than a header.
 *
 * @param {string} sentence
 * @returns {boolean}
 */
function isSentenceLike(sentence) {
  const words = sentence.split(/\s+/).filter((word) => word !== '')
  if (words.length < 2) return false
  return words.some((word) => /^[a-z][a-z'-]{2,}/.test(word))
}

/**
 * @param {string} text
 * @returns {number}
 */
function cjkCount(text) {
  return (String(text).match(/[\u4e00-\u9fff]/g) ?? []).length
}

/**
 * @param {string} text
 * @returns {string}
 */
function clean(text) {
  return String(text ?? '')
    .replace(/\[(图|公式|\?)\]/g, ' ')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/**
 * @param {string} text
 * @returns {string[]}
 */
function splitSentences(text) {
  return text
    .split(/(?<=[。！？!?；;])|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 5)
}

/**
 * @param {string} sentence
 * @param {number} max
 * @returns {string}
 */
function trimTo(sentence, max) {
  if (sentence.length <= max) return sentence
  const head = sentence.slice(0, max)
  const cut = Math.max(head.lastIndexOf('，'), head.lastIndexOf(','), head.lastIndexOf('；'), head.lastIndexOf('、'))
  return `${cut >= Math.floor(max / 2) ? head.slice(0, cut) : head}…`
}
