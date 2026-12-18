/** Pure queue selection: include every due note once per response; optional limit only. */

/**
 * The calendar day of an instant, in UTC, as `YYYY-MM-DD`.
 *
 * The day boundary is an input decision: this module never reads the clock, so a
 * caller that wants local days passes the local date string instead.
 *
 * @param {string} atIso
 * @returns {string}
 */
export function dayOf(atIso) {
  const parsed = Date.parse(atIso)
  if (!Number.isFinite(parsed)) throw new Error(`不是有效时间：${atIso}`)
  return new Date(parsed).toISOString().slice(0, 10)
}

/**
 * How many times in a row the newest grades are "忘了" (1).
 *
 * Pure, newest-first input, so the queue can hand it today's ledger without
 * knowing anything about storage.
 *
 * @param {(number|{grade: number})[]} greades Newest first.
 * @returns {number}
 */
export function consecutiveLapsesFromNewest(grades) {
  let count = 0
  for (const entry of grades ?? []) {
    const grade = Math.trunc(Number(typeof entry === 'object' && entry !== null ? entry.grade : entry))
    if (grade !== 1) break
    count += 1
  }
  return count
}

/**
 * Build one day's queue from the notes that are due.
 *
 * @param {{
 *   dueNotes: (string|{noteId: string})[],
 *   limit?: number,
 * }} input
 * @returns {{
 *   notes: string[],
 *   total: number,
 *   limit: number|null,
 *   truncated: boolean,
 *   reason: string,
 * }}
 */
export function planDay(input) {
  const askedLimit = Number.isFinite(Number(input?.limit)) && Number(input.limit) > 0
    ? Math.trunc(Number(input.limit))
    : null
  const due = (input?.dueNotes ?? []).map(idOf)

  // Stable order: keep the given order, drop duplicates (a note is one card).
  const ordered = []
  const used = new Set()
  for (const noteId of due) {
    if (used.has(noteId)) continue
    used.add(noteId)
    ordered.push(noteId)
  }

  const notes = askedLimit === null ? ordered : ordered.slice(0, askedLimit)
  const truncated = notes.length < ordered.length
  return {
    notes,
    total: ordered.length,
    limit: askedLimit,
    truncated,
    reason: truncated
      ? `到期 ${ordered.length} 张，按你给的 limit=${askedLimit} 只列 ${notes.length} 张`
      : `到期 ${ordered.length} 张，全部列出（做多少自己决定）`,
  }
}

/**
 * Carry today's unfinished items into tomorrow.
 *
 * 没有上限也就不存在"翻倍"这个说法了（t74）：未完成的就是明天仍然到期的那批，
 * 一个数都不加。这个函数现在只负责把清单原样递过去，并说清楚它只是顺延。
 *
 * @param {{ unfinished: (string|{noteId: string})[] }} input
 * @returns {{ carried: string[], note: string }}
 */
export function carryOver(input) {
  const carried = (input?.unfinished ?? []).map(idOf)
  return {
    carried,
    note: carried.length === 0
      ? '今天没有未完成的，明天照常'
      : `今天没做完的 ${carried.length} 张顺延到明天（不设上限，也就不存在翻倍）`,
  }
}

/**
 * @param {string|{noteId: string}} entry
 * @returns {string}
 */
function idOf(entry) {
  return typeof entry === 'string' ? entry : String(entry.noteId)
}
