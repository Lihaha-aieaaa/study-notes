/**
 * The **graph** selection: a set of notes picked in the panel, kept apart from
 * the reader's text selection.
 *
 * Why a second store instead of reusing `src/selections.js`: the two selections
 * answer different questions ("this paragraph" vs "these N notes"), carry
 * different data (text + figures vs note ids), and — the part the user asked
 * for explicitly — must not clear each other. Sharing one store would make
 * "点 × 清掉阅读器选区" also delete the graph selection, which is precisely the
 * bug this split prevents.
 *
 * Like the reader selection it is **in memory only**: a note set that outlived
 * the process would be a different thing than what the panel is showing.
 *
 * @module study-notes/graph-selection
 */
/** How long a graph selection stays usable. */
export const DEFAULT_GRAPH_SELECTION_TTL_MS = 30 * 60 * 1000

/** Never accept more than this many notes in one selection. */
export const MAX_GRAPH_NOTES = 200

/**
 * @param {{ now?: () => number, ttlMs?: number, randomId?: () => string }} [options]
 */
export function createNoteSelectionStore(options = {}) {
  const now = options.now ?? (() => Date.now())
  const ttlMs = options.ttlMs ?? DEFAULT_GRAPH_SELECTION_TTL_MS
  const randomId = options.randomId ?? defaultId

  /** @type {{ id: string, noteIds: string[], notes: { id: string, title: string, page: number|null }[], at: number } | null} */
  let current = null

  return {
    /**
     * Record a set of notes, replacing the previous set.
     *
     * @param {{ noteIds?: unknown, notes?: unknown }} input
     * @returns {object} The stored selection.
     */
    put(input = {}) {
      const notes = normalizeNotes(input.notes, input.noteIds)
      if (notes.length === 0) throw new Error('图谱选区至少要有一张笔记')
      current = {
        id: randomId(),
        noteIds: notes.map((note) => note.id),
        notes,
        at: now(),
      }
      return present(current)
    },

    /** @returns {object|null} */
    peek() {
      if (current === null) return null
      if (now() - current.at > ttlMs) {
        current = null
        return null
      }
      return present(current)
    },

    /** @returns {boolean} */
    clear() {
      if (current === null) return false
      current = null
      return true
    },

    ttlMs,
  }
}

/**
 * @param {unknown} notes
 * @param {unknown} noteIds
 * @returns {{ id: string, title: string, page: number|null }[]}
 */
function normalizeNotes(notes, noteIds) {
  const out = []
  const seen = new Set()
  const source = Array.isArray(notes) ? notes : []
  for (const note of source) {
    const id = typeof note === 'string' ? note : note?.id
    if (typeof id !== 'string') continue
    const trimmed = id.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push({
      id: trimmed,
      title: typeof note?.title === 'string' ? note.title : '',
      page: Number.isFinite(Number(note?.page)) ? Number(note.page) : null,
    })
    if (out.length >= MAX_GRAPH_NOTES) return out
  }
  if (out.length > 0) return out
  // A client may send only ids; titles are cosmetic, the count is not.
  for (const value of Array.isArray(noteIds) ? noteIds : []) {
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (trimmed === '' || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push({ id: trimmed, title: '', page: null })
    if (out.length >= MAX_GRAPH_NOTES) break
  }
  return out
}

/**
 * @param {{ id: string, noteIds: string[], notes: object[], at: number }} entry
 * @returns {object}
 */
function present(entry) {
  return {
    id: entry.id,
    noteIds: [...entry.noteIds],
    notes: entry.notes.map((note) => ({ ...note })),
    count: entry.noteIds.length,
    at: new Date(entry.at).toISOString(),
  }
}

/**
 * @returns {string}
 */
function defaultId() {
  return `g-${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
}
