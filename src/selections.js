/**
 * Live selections: every框选 made in this Host process, addressed by id.
 *
 * Until 2026-11-08 this held **one** entry and a second selection replaced the
 * first. Multi-segment selection (t25) needs several to stay usable at once:
 * 「每段各建一张 note」 means the model calls `study_note_create` once per
 * segment id, and every one of those ids has to resolve. So the store is a
 * `Map<id, entry>` with a per-entry clock, `require(id)` looks the id up, and
 * `peek()`/`require()` (no id) mean the newest still-live one.
 *
 * Why this exists at all: the model must be able to say "make this a note"
 * **without repeating the text** (design doc §4.13, parameter principle 1) —
 * re-typing a formula is how a formula gets mangled, and it costs tokens for
 * nothing. So the reader hands the Host the selection once, gets an id back,
 * and the tool takes the id.
 *
 * Why it is deliberately **not** persisted: "选区已经不存在（比如页面刷新过），
 * 工具直接报「选区已失效，请重新框选」，不许拿缓存里的旧内容猜" — the failure
 * has to be loud, and a selection that survives a restart would quietly be a
 * different thing than what the user is looking at. The process is the
 * boundary; that is the whole point.
 *
 * @module study-notes/selections
 */
import { figureRef, figureUrl } from './figure-ref.js'

/** The exact wording the design doc fixes for an invalid selection (§4.13). */
export const SELECTION_EXPIRED_MESSAGE = '选区已失效，请重新框选'

/** How long one selection stays usable after it was made. */
export const DEFAULT_SELECTION_TTL_MS = 30 * 60 * 1000

/**
 * Thrown when a selection id is unknown, replaced, cleared, or expired.
 *
 * The message is the contract: callers show it verbatim and must not fall
 * back to any cached text.
 */
export class SelectionExpiredError extends Error {
  /**
   * @param {string} [detail] Optional internal note (never shown instead of the contract message).
   */
  constructor(detail = '') {
    super(SELECTION_EXPIRED_MESSAGE)
    this.name = 'SelectionExpiredError'
    this.code = 'selection-expired'
    this.detail = detail
  }
}

/**
 * Create one in-memory selection store.
 *
 * `now` and `ttlMs` are injectable so the expiry behaviour is testable
 * without waiting half an hour.
 *
 * @param {{ now?: () => number, ttlMs?: number, randomId?: () => string }} [options]
 */
export function createSelectionStore(options = {}) {
  const now = options.now ?? (() => Date.now())
  const ttlMs = options.ttlMs ?? DEFAULT_SELECTION_TTL_MS
  const randomId = options.randomId ?? defaultId

  /** @type {Map<string, { id: string, text: string, title: string, materialId: string|null, path: string|null, page: number|null, pageEnd: number|null, paraStart: number|null, paraEnd: number|null, blocks: number, images: { ref: string, url: string }[], at: number }>} */
  const entries = new Map()
  /** Insertion order, so two selections made in the same millisecond still rank. */
  let seq = 0

  /** Drop entries whose own clock ran out (per entry, not per store). */
  function sweep() {
    const deadline = now()
    for (const [id, entry] of entries) {
      if (deadline - entry.at > ttlMs) entries.delete(id)
    }
  }

  /** The newest still-live entry, or null. */
  function newestLive() {
    sweep()
    let best = null
    for (const entry of entries.values()) {
      if (best === null || entry.at > best.at || (entry.at === best.at && entry.seq > best.seq)) best = entry
    }
    return best
  }

  return {
    /**
     * Record a selection and keep it live alongside the previous ones.
     *
     * §4.12's "一次只有一个活动选区" was the rule until multi-segment selection
     * (t25, 2026-11-08): a second marquee **adds** a chip and both stay usable,
     * because 「每段各建一张 note」 needs every id to resolve. The cap (8) lives
     * in the UI; the store just keeps whatever it is given until it expires.
     *
     * @param {{ text?: string, title?: string, materialId?: string|null, path?: string|null, page?: number|null, pageEnd?: number|null, paraStart?: number|null, paraEnd?: number|null, blocks?: number, images?: unknown[] }} input
     * @returns {object} The stored selection (with its id).
     */
    put(input = {}) {
      const text = typeof input.text === 'string' ? input.text : ''
      const images = normalizeImages(input.images)
      if (text.trim() === '' && images.length === 0) {
        throw new Error('a selection needs text or at least one figure')
      }
      const entry = {
        id: randomId(),
        text,
        title: typeof input.title === 'string' ? input.title : '',
        materialId: nonEmpty(input.materialId),
        path: nonEmpty(input.path),
        page: positiveInt(input.page),
        pageEnd: positiveInt(input.pageEnd) ?? positiveInt(input.page),
        paraStart: positiveInt(input.paraStart),
        paraEnd: positiveInt(input.paraEnd),
        blocks: Number.isFinite(Number(input.blocks)) ? Number(input.blocks) : 0,
        images,
        at: now(),
        seq: (seq += 1),
      }
      entries.set(entry.id, entry)
      return present(entry)
    },

    /**
     * Resolve one live selection by id, or throw `SelectionExpiredError`.
     *
     * With no id the newest live selection is meant (the design's "当前选区").
     * An id that was never stored, or whose own TTL ran out, fails with the
     * contract message — never a fallback to a different selection.
     *
     * @param {string} [id]
     * @returns {object} The live selection.
     */
    require(id) {
      sweep()
      const wanted = typeof id === 'string' && id.trim() !== '' ? id.trim() : null
      if (wanted === null) {
        const latest = newestLive()
        if (latest === null) throw new SelectionExpiredError('no selection has been made in this Host process')
        return present(latest)
      }
      const entry = entries.get(wanted)
      if (entry === undefined) throw new SelectionExpiredError(`selection ${wanted} is not live`)
      return present(entry)
    },

    /**
     * The live selection, or null. For the reader/chip route, not for tools.
     *
     * @returns {object|null}
     */
    peek() {
      const latest = newestLive()
      return latest === null ? null : present(latest)
    },

    /**
     * Every live selection, newest first — the chip list reads this.
     *
     * @returns {object[]}
     */
    list() {
      sweep()
      return [...entries.values()]
        .sort((a, b) => b.at - a.at || b.seq - a.seq)
        .map(present)
    },

    /**
     * Forget one selection by id, or every selection when no id is given.
     *
     * @param {string} [id] Clear just this one when given.
     * @returns {boolean} Whether something was cleared.
     */
    clear(id) {
      sweep()
      const wanted = typeof id === 'string' && id.trim() !== '' ? id.trim() : null
      if (wanted === null) {
        if (entries.size === 0) return false
        entries.clear()
        return true
      }
      return entries.delete(wanted)
    },

    /** Time to live, exposed for documentation and tests. */
    ttlMs,
  }
}

/**
 * @param {object} entry
 * @returns {object}
 */
function present(entry) {
  return {
    id: entry.id,
    text: entry.text,
    chars: entry.text.replace(/\s+/g, '').length,
    title: entry.title,
    materialId: entry.materialId,
    path: entry.path,
    page: entry.page,
    pageEnd: entry.pageEnd,
    paraStart: entry.paraStart,
    paraEnd: entry.paraEnd,
    blocks: entry.blocks,
    images: entry.images.map((image) => ({ ...image })),
    at: new Date(entry.at).toISOString(),
  }
}

/**
 * Accept either `{ ref, url }` objects or asset URLs / refs as plain strings.
 *
 * @param {unknown} images
 * @returns {{ ref: string, url: string }[]}
 */
function normalizeImages(images) {
  if (!Array.isArray(images)) return []
  const out = []
  const seen = new Set()
  for (const image of images) {
    const candidate = typeof image === 'string' ? image : image?.ref ?? image?.url
    // One normaliser for the whole plugin: `src/assets.js` owns what a figure
    // reference is, so a selection cannot accept a shape the route would refuse.
    const ref = figureRef(candidate)
    if (ref === null || seen.has(ref)) continue
    seen.add(ref)
    out.push({ ref, url: figureUrl(ref) })
  }
  return out
}

/**
 * @param {unknown} value
 * @returns {string|null}
 */
function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/**
 * @param {unknown} value
 * @returns {number|null}
 */
function positiveInt(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : null
}

/**
 * @returns {string}
 */
function defaultId() {
  return `s-${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
}
